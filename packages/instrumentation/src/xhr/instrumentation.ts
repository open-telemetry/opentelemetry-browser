/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes, Context, Span } from '@opentelemetry/api';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';
import { version } from '../../package.json' with { type: 'json' };
import { isTracingSuppressed } from '../utils/isTracingSuppressed.ts';
import { getNetworkContextRegistry } from '../utils/NetworkContextRegistry.ts';
import {
  getHttpClientSpanName,
  getXHRBodyLength,
  normalizeHttpRequestMethod,
} from '../utils/request.ts';
import { matchesUrl, parseUrl, serverPortFromUrl } from '../utils/url.ts';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from './semconv.ts';
import type { XhrInstrumentationConfig } from './types.ts';

type XhrOpenFunction = typeof XMLHttpRequest.prototype.open;
type XhrSendFunction = typeof XMLHttpRequest.prototype.send;
type XhrEventName = 'abort' | 'timeout' | 'error' | 'load';
type XhrRecord = {
  method: string;
  url: URL;
  start?: number;
  span?: Span;
  listeners?: Record<XhrEventName, (...args: unknown[]) => unknown>;
};

export class XhrInstrumentation extends InstrumentationBase<XhrInstrumentationConfig> {
  // To keep references to span/xhr tuples across XHR events and stores
  // init data like URL and method
  private _xhrSpanMap: WeakMap<XMLHttpRequest, XhrRecord> = new WeakMap();

  constructor(config: XhrInstrumentationConfig = {}) {
    super('@opentelemetry/browser-instrumentation/xhr', version, config);
  }

  protected override _init(): void {
    // `_wrap` throws if a third-party script has locked the target methods via
    // Object.defineProperty(XMLHttpRequest.prototype, 'open', { configurable: false, ... }).
    try {
      this._wrap(XMLHttpRequest.prototype, 'open', this._patchOpen());
    } catch (err) {
      throw new Error(
        `Failed to patch XMLHttpRequest.prototype.open: ${this._toError(err).message}`,
        { cause: err },
      );
    }

    try {
      this._wrap(XMLHttpRequest.prototype, 'send', this._patchSend());
    } catch (err) {
      throw new Error(
        `Failed to patch XMLHttpRequest.prototype.send: ${this._toError(err).message}. The open patch stays in place and passes calls through.`,
        { cause: err },
      );
    }
  }

  /**
   * Patches the "open" method of XmlHttpRequest
   */
  private _patchOpen(): (original: XhrOpenFunction) => XhrOpenFunction {
    return (original) => {
      const instrumentation = this;

      return function patchedOpen(
        this: XMLHttpRequest,
        ...args: Parameters<XhrOpenFunction>
      ): ReturnType<XhrOpenFunction> {
        if (!instrumentation.isEnabled()) {
          return original.apply(this, args);
        }
        try {
          const method = args[0];
          const urlArgument =
            typeof args[1] === 'string' ? args[1] : args[1].toString();
          const url = parseUrl(urlArgument);
          const shouldIgnoreUrl = matchesUrl(
            url.href,
            instrumentation._config.ignoreUrls,
          );
          if (shouldIgnoreUrl) {
            return original.apply(this, args);
          }
          instrumentation._xhrSpanMap.set(this, { method, url });
        } catch (e: unknown) {
          instrumentation._diag.error(
            'Failed to instrument XmlHttpRequest.open',
            e,
          );
        }
        return original.apply(this, args);
      } as XhrOpenFunction;
    };
  }

  /**
   * Patches the "send" method of XmlHttpRequest
   */
  private _patchSend(): (original: XhrSendFunction) => XhrSendFunction {
    return (original) => {
      const instrumentation = this;

      return function patchedSend(
        this: XMLHttpRequest,
        ...args: Parameters<XhrSendFunction>
      ): ReturnType<XhrSendFunction> {
        // Exporters suppress tracing around their own requests. Pass those
        // through untouched, so hooks and propagators never see them. Checked
        // in `send`, not `open`, because `send` starts the request.
        if (
          !instrumentation.isEnabled() ||
          isTracingSuppressed(context.active())
        ) {
          return original.apply(this, args);
        }

        // Instrument the method if the XHR was previously picked in `open`
        const xhrRecord = instrumentation._xhrSpanMap.get(this);
        // A record with a span is in flight: the browser throws an
        // InvalidStateError for this `send`, which must not replace that span.
        // https://xhr.spec.whatwg.org/#the-send()-method
        if (xhrRecord && !xhrRecord.span) {
          try {
            const { method, url } = xhrRecord;
            const span = instrumentation._createSpan(url, method);
            xhrRecord.span = span;
            xhrRecord.start = performance.now();

            if (instrumentation._config.measureRequestSize && args?.[0]) {
              const bodyLength = getXHRBodyLength(args[0]);
              if (bodyLength) {
                span.setAttribute(ATTR_HTTP_REQUEST_BODY_SIZE, bodyLength);
              }
            }

            const onAbort = () => instrumentation._endSpan(this, 'abort');
            const onError = () => instrumentation._endSpan(this, 'error');
            const onTimeout = () => instrumentation._endSpan(this, 'timeout');
            const onLoad = () => instrumentation._endSpan(this, 'load');
            xhrRecord.listeners = {
              abort: onAbort,
              error: onError,
              timeout: onTimeout,
              load: onLoad,
            };

            const xhrContext = trace.setSpan(context.active(), span);
            context.with(xhrContext, () => {
              this.addEventListener('abort', onAbort);
              this.addEventListener('error', onError);
              this.addEventListener('timeout', onTimeout);
              this.addEventListener('load', onLoad);
              instrumentation._callRequestHook(span, this);
              instrumentation._addHeaders(this, url, xhrContext);
            });
          } catch (e: unknown) {
            // failed to instrument request, remove span
            instrumentation._diag.error(
              'Failed to instrument XMLHttpRequest.send',
              e,
            );
            instrumentation._xhrSpanMap.delete(this);
          }
        }
        return original.apply(this, args);
      } as XhrSendFunction;
    };
  }

  /**
   * Creates a new span when method "send" is called
   */
  private _createSpan(url: URL, origMethod: string): Span {
    const { knownMethods, sanitizeUrl } = this._config;
    const normMethod = normalizeHttpRequestMethod(origMethod, knownMethods);
    const attributes = {} as Attributes;

    attributes[ATTR_HTTP_REQUEST_METHOD] = normMethod;
    if (normMethod !== origMethod) {
      attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = origMethod;
    }
    attributes[ATTR_URL_FULL] = sanitizeUrl ? sanitizeUrl(url.href) : url.href;
    attributes[ATTR_SERVER_ADDRESS] = url.hostname;
    const serverPort = serverPortFromUrl(url);
    if (serverPort) {
      attributes[ATTR_SERVER_PORT] = serverPort;
    }

    return this.tracer.startSpan(getHttpClientSpanName(normMethod), {
      kind: SpanKind.CLIENT,
      attributes,
    });
  }

  /**
   * Finish span, add attributes, network events etc.
   */
  private _endSpan(xhr: XMLHttpRequest, eventName: XhrEventName) {
    const xhrRecord = this._xhrSpanMap.get(xhr);

    if (xhrRecord?.listeners) {
      for (const k of Object.keys(xhrRecord.listeners)) {
        xhr.removeEventListener(
          k as XhrEventName,
          xhrRecord.listeners[k as XhrEventName],
        );
      }
    }

    if (xhrRecord?.span) {
      const { span, url, start } = xhrRecord;

      // Status code only has a meaningful value if request got a response
      if (eventName === 'load') {
        span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, xhr.status);
      }

      if (eventName !== 'abort') {
        // https://github.com/open-telemetry/semantic-conventions/blob/main/docs/http/http-spans.md#status
        // 1xx/2xx/3xx MUST be left unset UNLESS there was another error (e.g. a
        // network error receiving the response body)
        const isErrorStatus =
          xhr.status >= 400 || eventName === 'error' || eventName === 'timeout';

        if (isErrorStatus) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          const errorType =
            xhr.status >= 400
              ? String(xhr.status)
              : eventName === 'error'
                ? 'Error'
                : 'TimeoutError';
          span.setAttribute(ATTR_ERROR_TYPE, errorType);
        }
      }

      this._xhrSpanMap.delete(xhr);
      this._applyAttributesAfterSend(span, xhr);
      span.end();

      getNetworkContextRegistry().register(span, {
        key: url.href,
        startPerfNow: Number(start),
        endPerfNow: performance.now(),
      });
    }
  }

  /**
   * Runs the user provided `applyCustomAttributesOnSpan` function
   */
  private _applyAttributesAfterSend(span: Span, xhr: XMLHttpRequest) {
    const applyCustomAttributesOnSpan =
      this._config.applyCustomAttributesOnSpan;
    if (applyCustomAttributesOnSpan) {
      this._safeExecute('applyCustomAttributesOnSpan hook failed', () =>
        applyCustomAttributesOnSpan(span, xhr),
      );
    }
  }

  private _callRequestHook(span: Span, xhr: XMLHttpRequest) {
    const requestHook = this._config.requestHook;

    if (requestHook) {
      this._safeExecute('requestHook failed', () => requestHook(span, xhr));
    }
  }

  /**
   * Adds custom headers to XMLHttpRequest
   */
  private _addHeaders(xhr: XMLHttpRequest, url: URL, ctx: Context) {
    // Propagate only if in request goes to same origin or is in the allow list
    const urlsToPropagate = this._config.propagateTraceHeaderCorsUrls;
    const sameOrigin = location.origin === url.origin;
    const shouldPropagate = sameOrigin || matchesUrl(url.href, urlsToPropagate);

    if (shouldPropagate) {
      // The carrier is a `Headers`, as for fetch, so the propagator sees the
      // same carrier for both and can read back what it set: an
      // XMLHttpRequest exposes none of its request headers.
      const headers = new Headers();
      this.propagator.inject(ctx, headers, {
        set: (h, k, v) => h.set(k, typeof v === 'string' ? v : String(v)),
      });
      for (const [name, value] of headers) {
        xhr.setRequestHeader(name, value);
      }
    } else if (this.propagator.fields().length > 0) {
      // Not calling inject: propagators may have side effects for headers that are never sent.
      this._diag.debug('headers inject skipped due to CORS policy');
    }
  }
}
