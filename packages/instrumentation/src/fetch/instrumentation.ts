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
  getFetchBodyLength,
  getHttpClientSpanName,
  normalizeHttpRequestMethod,
} from '../utils/request.ts';
import { matchesUrl, parseUrl, serverPortFromUrl } from '../utils/url.ts';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from './semconv.ts';
import type {
  FetchError,
  FetchInstrumentationConfig,
  FetchResponse,
} from './types.ts';

export class FetchInstrumentation extends InstrumentationBase<FetchInstrumentationConfig> {
  // To keep track of the resources
  private _spanResources: Map<Span, PerformanceResourceTiming> = new Map();

  constructor(config: FetchInstrumentationConfig = {}) {
    super('@opentelemetry/browser-instrumentation/fetch', version, config);
  }

  protected override _init(): void {
    try {
      // `_wrap` throws if a third-party script has locked globalThis.fetch via
      // Object.defineProperty(window, 'fetch', { configurable: false, ... }).
      this._wrap(globalThis, 'fetch', this._patchConstructor());
    } catch (err) {
      throw new Error(
        `Failed to patch globalThis.fetch: ${this._toError(err).message}`,
        { cause: err },
      );
    }
  }

  /**
   * Returns the wrapper for `globalThis.fetch`.
   */
  private _patchConstructor(): (original: typeof fetch) => typeof fetch {
    return (original) => {
      const instrumentation = this;

      return function patchConstructor(
        this: typeof globalThis,
        ...args: Parameters<typeof fetch>
      ): Promise<Response> {
        // Exporters suppress tracing around their own requests. Pass those
        // through untouched, so hooks and propagators never see them.
        if (
          !instrumentation.isEnabled() ||
          isTracingSuppressed(context.active())
        ) {
          return original.apply(this, args);
        }

        // Reference to the Span in case there is an exception after creating it,
        // so the fallback below can still end it
        let trucatedSpan: Span | undefined;
        // `original` runs at most once: `called` is set before calling it and
        // `result` once it returned, so the fallback below never repeats it.
        let called = false;
        let result: { value: Promise<Response> } | undefined;
        // The merge below consumes the caller's Request body, so the fallback
        // sends the merged Request instead.
        let fallbackArgs = args;
        try {
          const instrConfig = instrumentation._config;
          const url = parseUrl(
            args[0] instanceof Request ? args[0].url : String(args[0]),
          ).href;

          const shouldIgnoreUrl = matchesUrl(url, instrConfig.ignoreUrls);
          if (shouldIgnoreUrl) {
            called = true;
            return original.apply(this, args);
          }

          // Per the Fetch spec, when fetch() is called with a Request object
          // and a separate init object, the init properties override the
          // Request's properties. Merge them into a new Request so that
          // downstream consumers (hooks, header injection, the actual fetch
          // call) see the correct final values.
          // See: https://developer.mozilla.org/en-US/docs/Web/API/Request/Request#parameters
          let options: Request | RequestInit;
          if (args[0] instanceof Request) {
            options = args[1] != null ? new Request(args[0], args[1]) : args[0];
          } else {
            options = args[1] || {};
          }
          if (options instanceof Request) {
            fallbackArgs = [options];
          }

          const createdSpan = instrumentation._createSpan(url, options);
          trucatedSpan = createdSpan;
          if (instrConfig.measureRequestSize) {
            const argsToMeasure: Parameters<typeof fetch> =
              options instanceof Request ? [options] : args;

            getFetchBodyLength(...argsToMeasure)
              .then((bodyLength) => {
                if (typeof bodyLength === 'number') {
                  createdSpan.setAttribute(
                    ATTR_HTTP_REQUEST_BODY_SIZE,
                    bodyLength,
                  );
                }
              })
              .catch((error) => {
                instrumentation._diag.warn('getFetchBodyLength', error);
              });
          }

          function endSpanOnError(span: Span, error: FetchError) {
            instrumentation._addFinalSpanAttributes(span, {
              status: error.status,
              error: error.name || error.message,
              aborted: error.name === 'AbortError',
            });
            instrumentation._applyAttributesAfterFetch(span, options, error);
            instrumentation._endSpan(span);
          }

          function endSpanOnSuccess(span: Span, response: Response) {
            instrumentation._addFinalSpanAttributes(span, response);
            instrumentation._applyAttributesAfterFetch(span, options, response);
            instrumentation._endSpan(span);
          }

          function onSuccess(span: Span, response: Response): Response {
            try {
              // Clone the response and eagerly consume the clone to detect
              // when the body transfer completes.  The original response is
              // returned to the caller untouched so that it passes internal
              // brand-checks required by APIs such as
              // WebAssembly.compileStreaming.
              // It consumes the entire body even if the user cancels reading it
              // from the original response. But it does work with `AbortController.abort()`
              // because it aborts the underlying fetch cancelling the original and clone streams
              // ref: https://github.com/open-telemetry/opentelemetry-js/pull/6521
              const resClone = response.clone();
              const body = resClone.body;
              if (body) {
                const reader = body.getReader();

                const read = (): void => {
                  reader.read().then(
                    ({ done }) => {
                      try {
                        if (done) {
                          endSpanOnSuccess(span, response);
                        } else {
                          read();
                        }
                      } catch (e) {
                        instrumentation._diag.error(
                          'Failed to finalize span after body read',
                          e,
                        );
                        instrumentation._addFinalSpanAttributes(span, {
                          status: response.status,
                        });
                        instrumentation._endSpan(span);
                      }
                    },
                    (error) => {
                      try {
                        endSpanOnError(span, {
                          name: error?.name,
                          message: error?.message,
                          status: response.status,
                          cause: error,
                        });
                      } catch (e) {
                        instrumentation._diag.error(
                          'Failed to end span after body read rejected',
                          e,
                        );
                        instrumentation._addFinalSpanAttributes(span, {
                          status: response.status,
                        });
                        instrumentation._endSpan(span);
                      }
                    },
                  );
                };
                read();
              } else {
                // some older browsers don't have .body implemented
                endSpanOnSuccess(span, response);
              }
            } catch (error) {
              instrumentation._diag.error(
                'Failed to read fetch response body',
                error,
              );
              instrumentation._addFinalSpanAttributes(span, {
                status: response.status,
              });
              instrumentation._endSpan(span);
            }
            return response;
          }

          function onError(span: Span, error: FetchError): never {
            try {
              endSpanOnError(span, error);
            } catch (e: unknown) {
              // endSpanOnError failed — fall back to ending the span directly.
              // No `status`: no response was ever received for this request.
              instrumentation._diag.error(
                'Failed to end span on fetch error',
                e,
              );
              instrumentation._addFinalSpanAttributes(span, {});
              instrumentation._endSpan(span);
            }
            throw error;
          }

          const fetchContext = trace.setSpan(context.active(), createdSpan);
          return context.with(fetchContext, () => {
            instrumentation._spanResources.set(createdSpan, {
              name: url,
              fetchStart: performance.now(),
            } as PerformanceResourceTiming);

            // Call request hook before injection so hooks cannot tamper with propagation headers.
            // Also, this means the hook will see `options.headers` in the same type as passed in,
            // rather than as a `Headers` instance set by `_addHeaders()`.
            instrumentation._callRequestHook(createdSpan, options);
            options = instrumentation._addHeaders(options, url, fetchContext);

            called = true;
            try {
              result = {
                value: original.apply(
                  globalThis,
                  options instanceof Request ? [options] : [url, options],
                ),
              };
            } catch (error) {
              // Native fetch never throws synchronously, but a wrapper or mock
              // may. End the span like a rejection, which rethrows the error.
              onError(createdSpan, error as FetchError);
            }
            // Throws if `original` returned a non-thenable, see the catch below.
            return result.value.then(
              onSuccess.bind(globalThis, createdSpan),
              onError.bind(globalThis, createdSpan),
            );
          });
        } catch (e: unknown) {
          // `original` threw: pass its error on, as uninstrumented fetch would.
          if (called && !result) {
            throw e;
          }
          instrumentation._diag.error('Failed to instrument fetch request', e);
        }
        // End the span if it was created before the exception, without
        // registering a resource: its timing does not cover the request.
        if (trucatedSpan) {
          instrumentation._spanResources.delete(trucatedSpan);
          // The status is left unset: the request itself has not failed (it is
          // sent below, or `original` returned a non-thenable whose outcome is
          // unknown), and the instrumentation failure is logged above.
          instrumentation._endSpan(trucatedSpan);
        }
        // `original` returned a non-thenable: return it unchanged.
        return result ? result.value : original.apply(this, fallbackArgs);
      };
    };
  }

  /**
   * Creates a new span
   */
  private _createSpan(
    url: string,
    options: Partial<Request | RequestInit> = {},
  ): Span {
    const attributes = {} as Attributes;
    const parsedUrl = parseUrl(url);
    const { knownMethods, sanitizeUrl } = this._config;
    const origMethod = options.method ?? 'GET';
    const normMethod = normalizeHttpRequestMethod(origMethod, knownMethods);
    const serverPort = serverPortFromUrl(parsedUrl);

    attributes[ATTR_HTTP_REQUEST_METHOD] = normMethod;
    attributes[ATTR_URL_FULL] = sanitizeUrl ? sanitizeUrl(url) : url;
    attributes[ATTR_SERVER_ADDRESS] = parsedUrl.hostname;
    if (serverPort) {
      attributes[ATTR_SERVER_PORT] = serverPort;
    }
    if (origMethod !== normMethod) {
      attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = origMethod;
    }

    return this.tracer.startSpan(getHttpClientSpanName(normMethod), {
      kind: SpanKind.CLIENT,
      attributes,
    });
  }

  /**
   * Adds the status code, span status and `error.type`. Runs before
   * `applyCustomAttributesOnSpan` so values the hook writes replace them.
   */
  private _addFinalSpanAttributes(span: Span, response: FetchResponse) {
    if (response.status !== undefined) {
      span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, response.status);
    }

    // https://github.com/open-telemetry/semantic-conventions/blob/main/docs/http/http-spans.md#status
    // 1xx/2xx/3xx MUST be left unset UNLESS there was another error (e.g. a
    // network error receiving the response body)
    if (!response.aborted) {
      const isErrorStatus =
        response.status === undefined ||
        response.status >= 400 ||
        response.error !== undefined;
      if (isErrorStatus) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        const errorType =
          response.error ??
          (response.status !== undefined ? String(response.status) : undefined);
        if (typeof errorType === 'string') {
          span.setAttribute(ATTR_ERROR_TYPE, errorType);
        }
      }
    }
  }

  /**
   * Finish span and register its resource context
   */
  private _endSpan(span: Span) {
    span.end();

    // Register the resource context for other instrumentations
    const resource = this._spanResources.get(span);
    if (resource) {
      this._spanResources.delete(span);
      getNetworkContextRegistry().register(span, {
        key: resource.name,
        startPerfNow: resource.fetchStart,
        endPerfNow: performance.now(),
      });
    }
  }

  private _applyAttributesAfterFetch(
    span: Span,
    request: Request | RequestInit,
    result: Response | FetchError,
  ) {
    const applyCustomAttributesOnSpan =
      this._config.applyCustomAttributesOnSpan;
    if (applyCustomAttributesOnSpan) {
      this._safeExecute('applyCustomAttributesOnSpan hook failed', () =>
        applyCustomAttributesOnSpan(span, request, result),
      );
    }
  }

  /**
   * Calls the request hook if defined
   */
  private _callRequestHook(span: Span, request: Request | RequestInit) {
    const requestHook = this._config.requestHook;

    if (requestHook) {
      this._safeExecute('requestHook failed', () => requestHook(span, request));
    }
  }

  /**
   * Add headers for the request and the given context if apply.
   * Returns the options to send, a copy when the caller passed an init object.
   */
  private _addHeaders(
    options: Request | RequestInit,
    url: string,
    ctx: Context,
  ): Request | RequestInit {
    // Propagate only if in request goes to same origin or is in the allow list
    const urlsToPropagate = this._config.propagateTraceHeaderCorsUrls;
    const urlOrigin = parseUrl(url).origin;
    const sameOrigin = location.origin === urlOrigin;
    const shouldPropagate = sameOrigin || matchesUrl(url, urlsToPropagate);

    if (shouldPropagate) {
      if (options instanceof Request) {
        // This mutates `Request.headers` in-place, because it is read-only
        // (per https://developer.mozilla.org/en-US/docs/Web/API/Request/headers),
        // so we cannot (easily) replace it.
        this.propagator.inject(ctx, options.headers, {
          set: (h, k, v) => h.set(k, typeof v === 'string' ? v : String(v)),
        });
      } else {
        // Otherwise, create a new Headers and a new init to avoid mutating
        // the caller's possibly re-used init and headers.
        const headers = new Headers(options.headers);
        this.propagator.inject(ctx, headers, {
          set: (h, k, v) => h.set(k, typeof v === 'string' ? v : String(v)),
        });
        return { ...options, headers };
      }
    } else if (this.propagator.fields().length > 0) {
      // Not calling inject: propagators may have side effects for headers that are never sent.
      this._diag.debug('headers inject skipped due to CORS policy');
    }
    return options;
  }
}
