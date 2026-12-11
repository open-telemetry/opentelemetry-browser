/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Span, TextMapPropagator } from '@opentelemetry/api';
import { propagation, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { hrTimeToMilliseconds, millisToHrTime } from '@opentelemetry/core';
import {
  B3InjectEncoding,
  B3Propagator,
  X_B3_SAMPLED,
  X_B3_SPAN_ID,
  X_B3_TRACE_ID,
} from '@opentelemetry/propagator-b3';
import type {
  InMemorySpanExporter,
  ReadableSpan,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';
import { HttpResponse, http } from 'msw';
import { setupWorker } from 'msw/browser';
import type { Mock, MockInstance } from 'vitest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { defaultSanitizeUrl, getNetworkContextRegistry } from '#utils';
import {
  callWithTracingSuppressed,
  enableForTest,
  getWrapDepth,
  setupTestDiagLogger,
  setupTestSpanExporter,
} from '#utils/test';
import type { FetchError } from '../fetch/index.ts';
import { FetchInstrumentation } from '../fetch/index.ts';
import type {
  XhrCustomAttributeFunction,
  XhrRequestHookFunction,
} from './index.ts';
import { XhrInstrumentation } from './index.ts';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from './semconv.ts';
import type { XhrInstrumentationConfig } from './types.ts';

const VITEST_SERVER_URL = new URL(location.href);
const VITEST_SERVER_NAME = VITEST_SERVER_URL.hostname;
const VITEST_SERVER_PORT = parseInt(VITEST_SERVER_URL.port, 10);
const networkContextRegistry = getNetworkContextRegistry();
const originalOpenFunction = XMLHttpRequest.prototype.open;
const originalSendFunction = XMLHttpRequest.prototype.send;

export const handlers = [
  http.get('/api/get', () => {
    return HttpResponse.json({ ok: true });
  }),
  http.post('/api/post', () => {
    return HttpResponse.json({ ok: true });
  }),
  http.all('/api/method', () => {
    return HttpResponse.json({ ok: true });
  }),
  http.get('/api/error', () => {
    return new HttpResponse(null, {
      status: 500,
      statusText: 'Internal Server Error',
    });
  }),
  http.get('/api/network-error', () => {
    return HttpResponse.error();
  }),
  http.get('/null-body-204', () => {
    return new HttpResponse(null, { status: 204 });
  }),
  http.get('/null-body-205', () => {
    return new HttpResponse(null, { status: 205 });
  }),
  http.get('/null-body-304', () => {
    return new HttpResponse(null, { status: 304 });
  }),
  http.get('/api/echo-headers.json', ({ request }) => {
    return HttpResponse.json({
      request: {
        headers: Object.fromEntries(request.headers),
      },
    });
  }),
  http.get('/api/stream', () => {
    let timer: number | undefined;
    let pushes = 0;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Continuously push data to simulate a long connection
        timer = setInterval(() => {
          if (pushes >= 25) {
            clearInterval(timer);
            controller.close();
            return;
          }
          pushes += 1;
          controller.enqueue(encoder.encode(`data: ${pushes}\n`));
        }, 50);
      },
    });

    const response = new HttpResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      },
    });

    return response;
  }),
  http.get('http://example.com/api/status.json', () => {
    return HttpResponse.json({ ok: true });
  }),
  http.get('http://example.com/api/echo-headers.json', ({ request }) => {
    return HttpResponse.json({
      request: {
        headers: Object.fromEntries(request.headers),
      },
    });
  }),
];

const doXhrRequest = (options: {
  method: string;
  url: string | URL;
  headers?: Record<string, string>;
  body?: Document | XMLHttpRequestBodyInit | null;
}): Promise<{ request: XMLHttpRequest; json: () => Promise<unknown> }> => {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(options.method, options.url);
    if (options.headers) {
      for (const entry of Object.entries(options.headers)) {
        xhr.setRequestHeader(entry[0], entry[1]);
      }
    }

    // Response like object to be returned
    const response = {
      request: xhr,
      json() {
        return Promise.resolve(JSON.parse(xhr.responseText));
      },
    };

    xhr.send(options.body);
    xhr.onerror = reject;
    xhr.onload = () => resolve(response);
  });
};

describe('XhrInstrumentation', () => {
  let inMemoryExporter: InMemorySpanExporter;
  let instrumentation: XhrInstrumentation;

  const msWorker = setupWorker(...handlers);

  beforeAll(async () => {
    await msWorker.start({ onUnhandledFrame: 'error', quiet: true });
    inMemoryExporter = setupTestSpanExporter();
  });

  beforeEach(() => {
    vi.spyOn(networkContextRegistry, 'register');
  });

  afterEach(() => {
    inMemoryExporter.reset();
    msWorker.resetHandlers();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    msWorker.stop();
  });

  const getUrlForPath = (path: string) => {
    const url = new URL(path, location.href);
    return url.href;
  };

  const scopeName = '@opentelemetry/browser-instrumentation/xhr';
  const getXhrSpans = () =>
    inMemoryExporter
      .getFinishedSpans()
      .filter((span) => span.instrumentationScope.name === scopeName);

  const waitForSpan = async (
    url: string,
    timeoutMs = 1000,
  ): Promise<ReturnType<typeof getXhrSpans>[0]> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const spans = getXhrSpans();
      const found = spans.find(
        (span) => span.attributes[ATTR_URL_FULL] === url,
      );
      if (found) {
        return found;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Span with URL "${url}" not captured within ${timeoutMs}ms`,
    );
  };

  const assertResourceRegistered = (options: {
    span: ReadableSpan;
    url: string;
    startTime: number;
    endTime: number;
  }) => {
    // Context has been stashed for the resource
    const registerMock = networkContextRegistry.register as unknown as Mock<
      typeof networkContextRegistry.register
    >;
    const registeredSpan = registerMock.mock.lastCall?.[0];
    const registerData = registerMock.mock.lastCall?.[1];

    expect(registerMock).toHaveBeenCalledOnce();
    expect(registerData?.key).toEqual(options.url);
    expect(registerData?.startPerfNow).toBeGreaterThanOrEqual(
      options.startTime,
    );
    // NOTE: `endPerfNow` is read when the span ends, which happens after the
    // response body has been drained, so callers must capture `endTime` once
    // the span has been exported, not when the request promise settles.
    expect(registerData?.endPerfNow).toBeLessThanOrEqual(options.endTime);
    expect(registeredSpan).toBeDefined();
    expect(registeredSpan?.spanContext()).toEqual(options.span.spanContext());
  };

  type PropagationResponse = { request: { headers: Record<string, string> } };
  const assertPropagationHeaders = async (
    response: { json: () => Promise<unknown> },
    span?: ReadableSpan,
  ): Promise<Record<string, string>> => {
    const { request } = (await response.json()) as PropagationResponse;

    if (span) {
      expect(request.headers[X_B3_TRACE_ID]).toEqual(
        span.spanContext().traceId,
      );
      expect(request.headers[X_B3_SPAN_ID]).toEqual(span.spanContext().spanId);
      expect(request.headers[X_B3_SAMPLED]).toEqual(
        String(span.spanContext().traceFlags),
      );
    } else {
      expect(request.headers[X_B3_TRACE_ID]).toBeUndefined();
      expect(request.headers[X_B3_SPAN_ID]).toBeUndefined();
      expect(request.headers[X_B3_SAMPLED]).toBeUndefined();
    }

    return request.headers;
  };

  describe('enable/disable', () => {
    afterEach(() => {
      XMLHttpRequest.prototype.open = originalOpenFunction;
      XMLHttpRequest.prototype.send = originalSendFunction;
    });

    it('should wrap XHR prototype at the first enable(), not when instantiated', () => {
      instrumentation = new XhrInstrumentation();
      expect(XMLHttpRequest.prototype.open).toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).toBe(originalSendFunction);
      expect(instrumentation.isEnabled()).toBe(false);

      enableForTest(instrumentation);
      expect(instrumentation.isEnabled()).toBe(true);
      expect(XMLHttpRequest.prototype.open).not.toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).not.toBe(originalSendFunction);
    });

    it('should not patch or emit when constructed but not enabled, until enable()', async () => {
      instrumentation = new XhrInstrumentation();
      const url = getUrlForPath('/api/get');

      await doXhrRequest({ method: 'GET', url });
      expect(XMLHttpRequest.prototype.open).toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).toBe(originalSendFunction);
      expect(getXhrSpans()).toHaveLength(0);

      enableForTest(instrumentation);
      await doXhrRequest({ method: 'GET', url });
      await waitForSpan(url);
      expect(instrumentation.isEnabled()).toBe(true);
      expect(getXhrSpans()).toHaveLength(1);
    });

    it('should not unwrap XHR prototype when disabled', () => {
      expect(XMLHttpRequest.prototype.open).toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).toBe(originalSendFunction);
      instrumentation = new XhrInstrumentation();
      enableForTest(instrumentation);
      expect(XMLHttpRequest.prototype.open).not.toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).not.toBe(originalSendFunction);
      instrumentation.disable();
      expect(XMLHttpRequest.prototype.open).not.toBe(originalOpenFunction);
      expect(XMLHttpRequest.prototype.send).not.toBe(originalSendFunction);
    });
    it('should not re-wrap XHR prototype across a disable/enable cycle', () => {
      instrumentation = new XhrInstrumentation();
      enableForTest(instrumentation);
      const wrappedOpen = XMLHttpRequest.prototype.open;
      const wrappedSend = XMLHttpRequest.prototype.send;

      instrumentation.disable();
      instrumentation.enable();

      // Re-wrapping would stack a layer that, with no unwrap available, could
      // never be removed.
      expect(XMLHttpRequest.prototype.open).toBe(wrappedOpen);
      expect(XMLHttpRequest.prototype.send).toBe(wrappedSend);
    });

    it('should stop and resume emitting spans across a disable/enable cycle', async () => {
      instrumentation = new XhrInstrumentation();
      enableForTest(instrumentation);
      const url = getUrlForPath('/api/get');

      instrumentation.disable();
      await doXhrRequest({ method: 'GET', url });
      expect(getXhrSpans()).toHaveLength(0);

      instrumentation.enable();
      await doXhrRequest({ method: 'GET', url });
      await waitForSpan(url);
      expect(getXhrSpans()).toHaveLength(1);
    });

    const wrappedMethods = ['open', 'send'];
    // Same behavior regardless the method that has the error
    wrappedMethods.forEach((method) => {
      describe(`when the XHR prototype "${method}" cannot be wrapped`, () => {
        // Simulate the production failure mode (third-party scripts locking
        // `XMLHttpRequest.prototype.send` via `Object.defineProperty` with `writable: false,
        // configurable: false`) by stubbing `_wrap` to throw the same TypeError
        // the browser would throw. We stub the method rather than actually
        // locking the property because a non-configurable slot is irreversible
        // within a realm, and the outer `afterEach` restores the prototype
        // methods via assignment, which would itself throw.
        const wrapError = new TypeError(
          `Cannot assign to read only property '${method}' of object '[object XMLHttpRequest.prototype]'`,
        );

        let wrapSpy: MockInstance;

        beforeEach(() => {
          instrumentation = new XhrInstrumentation();
          // Shadows the inherited prototype method with an own property.
          wrapSpy = vi
            .spyOn(instrumentation, '_wrap')
            .mockImplementation((_target: unknown, prop: string) => {
              if (prop === method) {
                throw wrapError;
              }
            });
        });

        it('should not throw when _wrap fails', () => {
          expect(() => enableForTest(instrumentation)).not.toThrow();
        });

        it('should leave XHR prototype unwrapped when _wrap fails', () => {
          enableForTest(instrumentation);
          expect(globalThis.XMLHttpRequest.prototype.open).toBe(
            originalOpenFunction,
          );
          expect(globalThis.XMLHttpRequest.prototype.send).toBe(
            originalSendFunction,
          );
        });

        it('should not retry _wrap after it fails', () => {
          enableForTest(instrumentation);
          wrapSpy.mockClear();
          expect(() => instrumentation.enable()).not.toThrow();
          instrumentation.enable();

          expect(wrapSpy).not.toHaveBeenCalled();
          expect(instrumentation.isEnabled()).toBe(false);
        });

        it('should log an error with the cause message', () => {
          const { error } = setupTestDiagLogger();
          enableForTest(instrumentation);

          // Component loggers forward to `diag.error(namespace, message, error)`.
          const loggedError = error.mock.calls[0]?.[2] as Error | undefined;
          expect(loggedError?.message).toContain(
            `Failed to patch XMLHttpRequest.prototype.${method}: ${wrapError.message}`,
          );
          expect(loggedError?.cause).toBe(wrapError);
        });
      });
    });

    // The partial-patch path, where `open` is really wrapped and `send` then
    // really fails. The stubbed-`_wrap` blocks above never patch anything, so
    // they cannot show what the orphaned `open` patch does.
    describe('when "send" fails after "open" was wrapped', () => {
      const OriginalXhr = globalThis.XMLHttpRequest;

      beforeEach(() => {
        // `_wrap` uses defineProperty, so only `configurable: false`
        // defeats it. That is irreversible, hence a throwaway subclass
        // prototype rather than the real XMLHttpRequest.prototype.
        class LockedXhr extends OriginalXhr {}
        Object.defineProperty(LockedXhr.prototype, 'send', {
          value: originalSendFunction,
          writable: false,
          configurable: false,
        });
        globalThis.XMLHttpRequest = LockedXhr;
      });

      afterEach(() => {
        globalThis.XMLHttpRequest = OriginalXhr;
      });

      it('should leave the "open" patch in place', () => {
        instrumentation = new XhrInstrumentation();
        enableForTest(instrumentation);

        expect(XMLHttpRequest.prototype.open).not.toBe(originalOpenFunction);
        expect(XMLHttpRequest.prototype.send).toBe(originalSendFunction);
      });

      it('should not stack another "open" patch on later enable() calls', () => {
        // A second wrap could never be undone, which is why a failed init is final.
        instrumentation = new XhrInstrumentation();
        enableForTest(instrumentation);
        expect(getWrapDepth(XMLHttpRequest.prototype.open)).toBe(1);

        instrumentation.enable();
        instrumentation.enable();

        expect(getWrapDepth(XMLHttpRequest.prototype.open)).toBe(1);
      });

      it('should log an error with the descriptive error', () => {
        const { error } = setupTestDiagLogger();
        instrumentation = new XhrInstrumentation();
        enableForTest(instrumentation);

        // Component loggers forward to `diag.error(namespace, message, error)`.
        const loggedError = error.mock.calls[0]?.[2] as Error | undefined;
        const cause = loggedError?.cause as Error | undefined;
        expect(cause).toBeInstanceOf(Error);
        expect(loggedError?.message).toBe(
          `Failed to patch XMLHttpRequest.prototype.send: ${cause?.message}. The open patch stays in place and passes calls through.`,
        );
      });

      it('should keep the orphaned "open" patch inert', async () => {
        instrumentation = new XhrInstrumentation();
        enableForTest(instrumentation);

        const { request } = await doXhrRequest({
          method: 'GET',
          url: getUrlForPath('/api/get'),
        });

        // The failed init left `isEnabled()` false, so `patchedOpen`
        // passes straight through: the request works and emits nothing.
        expect(request.status).toBe(200);
        expect(getXhrSpans()).toHaveLength(0);
      });
    });
  });

  describe('instrumentation', () => {
    // Each call creates a new instance that wraps XHR again on top of the old
    // wrapper. Earlier layers are disabled and pass calls through.
    const enableWithConfig = (config?: XhrInstrumentationConfig) => {
      instrumentation?.disable();
      instrumentation = new XhrInstrumentation(config);
      instrumentation.enable();
    };

    beforeEach(() => {
      enableWithConfig();
    });

    afterEach(() => {
      instrumentation?.disable();
    });

    it('should still do the Request even if the instrumentation fails', async () => {
      const injectSpy = vi
        .spyOn(propagation, 'inject')
        .mockThrow('Injection Error');
      const url = getUrlForPath('/api/get');
      const result = await doXhrRequest({ method: 'GET', url }).then((r) =>
        r.json(),
      );

      // inject is called
      expect(injectSpy).toHaveBeenCalled();
      expect(result).toEqual({ ok: true });
      injectSpy.mockReset();
    });

    // NOTE: test of the former instrumentation also check for
    // XHR opened with async=false. Doing such request here makes the test
    // to timeout. This is probably because MSW handlers work in the same thread.
    it('should create spans when the request is "sent"', async () => {
      const delay = 50;
      const url = getUrlForPath('/api/get');
      const xhr = new XMLHttpRequest();
      // NOTE: read the same clock the SDK uses for the span start time
      // (`Date.now()`, truncated to whole milliseconds). Mixing it with a
      // `performance.now()` reading makes the delay check below flaky, since
      // the two clocks can differ by up to a millisecond.
      const openTime = millisToHrTime(Date.now());
      xhr.open('GET', url);

      // Simulate some work between open and send
      await new Promise((r) => setTimeout(r, delay));

      const startTime = performance.now();
      xhr.send();

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);
      // Span is sterted after the delay between open and send
      expect(
        hrTimeToMilliseconds(span.startTime) - hrTimeToMilliseconds(openTime),
      ).toBeGreaterThanOrEqual(delay);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should create spans for GET requests', async () => {
      const url = getUrlForPath('/api/get');
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(
        span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL],
      ).toBeUndefined();
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should create spans for POST requests', async () => {
      const url = getUrlForPath('/api/post');
      const startTime = performance.now();
      await doXhrRequest({ method: 'post', url }).then((r) => r.json());

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('POST');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('POST');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe('post');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toBeUndefined(); // requires config set to true
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should name the span HTTP for an unknown method', async () => {
      const url = getUrlForPath('/api/method');
      await doXhrRequest({ method: 'PROPFIND', url });

      const span = await waitForSpan(url);
      expect(span.name).toBe('HTTP');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('_OTHER');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe(
        'PROPFIND',
      );
    });

    it('should normalize lowercase known methods case-insensitively', async () => {
      const url = getUrlForPath('/api/method');
      await doXhrRequest({ method: 'patch', url });

      const span = await waitForSpan(url);
      expect(span.name).toBe('PATCH');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('PATCH');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe('patch');
    });

    it('should use a configured method as the span name', async () => {
      enableWithConfig({ knownMethods: ['PROPFIND'] });
      const url = getUrlForPath('/api/method');
      await doXhrRequest({ method: 'PROPFIND', url });

      const span = await waitForSpan(url);
      expect(span.name).toBe('PROPFIND');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('PROPFIND');
      expect(
        span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL],
      ).toBeUndefined();
    });

    it('should match configured knownMethods case-insensitively', async () => {
      enableWithConfig({ knownMethods: ['PROPFIND'] });
      const url = getUrlForPath('/api/method');
      await doXhrRequest({ method: 'propfind', url });

      const span = await waitForSpan(url);
      expect(span.name).toBe('PROPFIND');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('PROPFIND');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe(
        'propfind',
      );
    });

    it('should treat every method as unknown when the known list is empty', async () => {
      enableWithConfig({ knownMethods: [] });
      const url = getUrlForPath('/api/get');
      await doXhrRequest({ method: 'GET', url });

      const span = await waitForSpan(url);
      expect(span.name).toBe('HTTP');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('_OTHER');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe('GET');
    });

    it('should create spans for QUERY requests', async () => {
      const url = getUrlForPath('/api/method');
      const startTime = performance.now();
      await doXhrRequest({ method: 'QUERY', url }).then((r) => r.json());

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('QUERY');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('QUERY');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should create spans for reused XHRs', async () => {
      const endSpanSpy = vi.spyOn(instrumentation, '_endSpan');

      const firstUrl = getUrlForPath('/api/get');
      const secondUrl = getUrlForPath('/api/method');
      const response = await doXhrRequest({ method: 'GET', url: firstUrl });
      const request = response.request;

      // make another request with the same XHR
      await new Promise((resolve) => {
        request.open('GET', secondUrl);
        request.send();
        request.onloadend = resolve;
      });

      // Both spans are exported
      let span = await waitForSpan(firstUrl);
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(firstUrl);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      span = await waitForSpan(secondUrl);
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(secondUrl);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      // `_endSpan` should be called once per span
      expect(endSpanSpy).toHaveBeenCalledTimes(2);
      endSpanSpy.mockReset();
    });

    it('should keep the span of a request that is sent again while in flight', async () => {
      propagation.setGlobalPropagator(
        new B3Propagator({ injectEncoding: B3InjectEncoding.MULTI_HEADER }),
      );
      onTestFinished(() => propagation.disable());
      const requestHook = vi.fn<XhrRequestHookFunction>();
      enableWithConfig({ requestHook });
      const url = getUrlForPath('/api/get');
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      const loaded = new Promise((resolve) => {
        xhr.onloadend = resolve;
      });
      xhr.send();

      expect(() => xhr.send()).toThrow(
        expect.objectContaining({ name: 'InvalidStateError' }),
      );
      await loaded;

      const span = await waitForSpan(url);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);
      expect(requestHook).toHaveBeenCalledOnce();
      expect(requestHook.mock.calls[0]?.[0].spanContext()).toEqual(
        span.spanContext(),
      );
      expect(getXhrSpans()).toHaveLength(1);
    });

    it('should create spans for requests with relative URLs', async () => {
      const url = '/api/get';
      const fullUrl = getUrlForPath(url);
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

      // Span is exported
      const span = await waitForSpan(fullUrl);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(fullUrl);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url: fullUrl, startTime, endTime });
    });

    it('should not record an error when the request is intentionally aborted', async () => {
      const url = getUrlForPath('/api/get');
      const startTime = performance.now();
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.send();
      xhr.abort();

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
      expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
      expect(span.status.code).toEqual(SpanStatusCode.UNSET);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should record an error when the request is aborted by a timeout', async () => {
      const timeout = 50;
      const url = getUrlForPath('/api/stream');
      const startTime = performance.now();
      const xhr = new XMLHttpRequest();
      xhr.timeout = timeout;
      xhr.open('GET', url);
      xhr.send();

      // wait till the timeout has passed
      await new Promise((res) => setTimeout(res, timeout + 1));

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('TimeoutError');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should record the exception for failed requests', async () => {
      const url = getUrlForPath('/api/error');
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url });

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(500);
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('500');

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should record the exception for network errors', async () => {
      const url = getUrlForPath('/api/network-error');
      const startTime = performance.now();
      // We know this is goin to throw
      try {
        const response = await doXhrRequest({ method: 'GET', url });
        expect(response).not.toBeDefined(); // fail if we get a response
      } catch (err) {
        expect(err).toBeDefined();
      }

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('Error');

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('204 (No Content) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-204');
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url });

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(204);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('205 (Reset Content) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-205');
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url });

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(205);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('304 (Not Modified) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-304');
      const startTime = performance.now();
      await doXhrRequest({ method: 'GET', url });

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(304);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    describe('with sanitizeUrl configuration', () => {
      beforeEach(() => {
        enableWithConfig({ sanitizeUrl: defaultSanitizeUrl });
      });

      it('should create spans for GET requests', async () => {
        const url = getUrlForPath('/api/get?api_key=secret&normal=value');
        const startTime = performance.now();
        await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

        // Span is exported (with sanitized URL)
        const span = await waitForSpan(defaultSanitizeUrl(url));
        const endTime = performance.now();
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toContain('api_key=REDACTED');
        expect(span.attributes[ATTR_URL_FULL]).toContain('normal=value');
        expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(
          VITEST_SERVER_NAME,
        );
        expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

        // Context has been registered for the resource
        assertResourceRegistered({ span, url, startTime, endTime });
      });
    });

    describe('with ignoreUrls configuration', () => {
      it('should not create spans for GET requests if URL matches', async () => {
        const url = getUrlForPath('/api/get');
        enableWithConfig({ ignoreUrls: [url] });
        await doXhrRequest({ method: 'GET', url });

        // No spans to export
        await expect(waitForSpan(url)).rejects.toThrow();
        // No resource registered
        expect(networkContextRegistry.register).not.toHaveBeenCalled();
      });
    });

    describe('when tracing is suppressed', () => {
      it('should not create a span, call hooks or register a resource', async () => {
        const requestHook = vi.fn();
        const applyCustomAttributesOnSpan = vi.fn();
        enableWithConfig({ requestHook, applyCustomAttributesOnSpan });
        const url = getUrlForPath('/api/get');

        const result = await callWithTracingSuppressed(() =>
          doXhrRequest({ method: 'GET', url }),
        ).then((r) => r.json());

        expect(result).toEqual({ ok: true });
        await expect(waitForSpan(url)).rejects.toThrow();
        expect(requestHook).not.toHaveBeenCalled();
        expect(applyCustomAttributesOnSpan).not.toHaveBeenCalled();
        expect(networkContextRegistry.register).not.toHaveBeenCalled();
      });

      it('should not inject headers with a propagator that ignores suppression', async () => {
        const fake: TextMapPropagator = {
          inject: (_ctx, carrier, setter) =>
            setter?.set(carrier, 'x-test', '1'),
          extract: (ctx) => ctx,
          fields: () => ['x-test'],
        };
        instrumentation?.disable();
        instrumentation = new XhrInstrumentation();
        enableForTest(instrumentation, { propagator: fake });
        const url = getUrlForPath('/api/echo-headers.json');

        const response = await callWithTracingSuppressed(() =>
          doXhrRequest({ method: 'GET', url }),
        );
        const headers = await assertPropagationHeaders(response);

        expect(headers['x-test']).toBeUndefined();
      });

      it('should check suppression at send, not at open', async () => {
        const url = getUrlForPath('/api/get');
        const send = (xhr: XMLHttpRequest) =>
          new Promise((resolve) => {
            xhr.onload = resolve;
            xhr.send();
          });

        const sentSuppressed = new XMLHttpRequest();
        sentSuppressed.open('GET', url);
        await callWithTracingSuppressed(() => send(sentSuppressed));

        await expect(waitForSpan(url)).rejects.toThrow();

        const openedSuppressed = new XMLHttpRequest();
        callWithTracingSuppressed(() => openedSuppressed.open('GET', url));
        await send(openedSuppressed);

        await waitForSpan(url);
        expect(getXhrSpans()).toHaveLength(1);
      });

      it('should instrument requests made after suppression ends', async () => {
        const url = getUrlForPath('/api/get');

        await callWithTracingSuppressed(() =>
          doXhrRequest({ method: 'GET', url }),
        );
        await doXhrRequest({ method: 'GET', url });

        await waitForSpan(url);
        expect(getXhrSpans()).toHaveLength(1);
      });
    });

    describe('with measureRequestSize configuration', () => {
      it('should not measure the size if not set', async () => {
        const url = getUrlForPath('/api/post');
        await doXhrRequest({ method: 'POST', url, body: 'body_content' }).then(
          (r) => r.json(),
        );

        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toBeUndefined();
      });

      it('should not measure the size if set to false', async () => {
        enableWithConfig({ measureRequestSize: false });
        const url = getUrlForPath('/api/post');
        await doXhrRequest({ method: 'POST', url, body: 'body_content' }).then(
          (r) => r.json(),
        );

        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toBeUndefined();
      });

      describe('with measureRequestSize set to true', () => {
        beforeEach(() => {
          enableWithConfig({ measureRequestSize: true });
        });

        it('should measure the size with string body', async () => {
          const body = 'body_content';
          const url = getUrlForPath('/api/post');
          await doXhrRequest({ method: 'POST', url, body }).then((r) =>
            r.json(),
          );

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });

        it('should measure the size with a Request object and a URLSearchParams body', async () => {
          const body = new URLSearchParams({ hello: 'world' });
          const url = getUrlForPath('/api/post');
          await doXhrRequest({
            method: 'POST',
            url,
            headers: { 'Content-Type': 'application/json' },
            body,
          }).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            'hello=world'.length,
          );
        });
      });
    });

    describe('with applyCustomAttributesOnSpan configuration', () => {
      it('should not break fetch or instrumentation if throws', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: () => {
            throw new Error('boom');
          },
        });
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        const endTime = performance.now();
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(
          VITEST_SERVER_NAME,
        );
        expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

        // Context has been registered for the resource
        assertResourceRegistered({ span, url, startTime, endTime });
      });

      it('should be able to set attributes on the span', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span) => {
            span.setAttribute('custom.foo', 'bar');
          },
        });
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        const endTime = performance.now();
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['custom.foo']).toEqual('bar');

        // Context has been registered for the resource
        assertResourceRegistered({ span, url, startTime, endTime });
      });

      it('should run after the instrumentation sets the status code, status and error type', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span) => {
            span.setAttribute(ATTR_HTTP_RESPONSE_STATUS_CODE, 299);
            span.setAttribute(ATTR_ERROR_TYPE, 'custom');
            span.setStatus({ code: SpanStatusCode.ERROR, message: 'custom' });
          },
        });
        const url = getUrlForPath('/api/error');
        await doXhrRequest({ method: 'GET', url });

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(299);
        expect(span.status).toEqual({
          code: SpanStatusCode.ERROR,
          message: 'custom',
        });
        expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('custom');
      });

      it('should be able to access to XHR object', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span, xhr) => {
            span.setAttribute('has.xhr.access', xhr instanceof XMLHttpRequest);
          },
        });
        const url = getUrlForPath('/api/get');
        await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['has.xhr.access']).toEqual(true);
      });
    });

    describe('with requestHook configuration', () => {
      it('should run once before send and allow attributes and headers to be set', async () => {
        let readyState: number | undefined;
        let recording: boolean | undefined;
        const requestHook = vi.fn<XhrRequestHookFunction>((span, xhr) => {
          readyState = xhr.readyState;
          recording = span.isRecording();
          span.setAttribute('custom.foo', 'bar');
          xhr.setRequestHeader('foo', 'bar');
        });
        const completionHook = vi.fn<XhrCustomAttributeFunction>();
        enableWithConfig({
          requestHook,
          applyCustomAttributesOnSpan: completionHook,
        });

        const url = getUrlForPath('/api/echo-headers.json');
        const response = await doXhrRequest({
          method: 'GET',
          url,
          headers: { baz: 'quux' },
        });
        const headers = await assertPropagationHeaders(response);
        const span = await waitForSpan(url);

        expect(requestHook).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          response.request,
        );
        expect(readyState).toBe(XMLHttpRequest.OPENED);
        expect(recording).toBe(true);
        expect(span.attributes['custom.foo']).toBe('bar');
        expect(headers['foo']).toBe('bar');
        expect(headers['baz']).toBe('quux');
        expect(completionHook).toHaveBeenCalledExactlyOnceWith(
          requestHook.mock.calls[0]?.[0],
          response.request,
        );
      });

      it('should log hook errors without interrupting the request or span', async () => {
        const error = new Error('boom');
        const requestHook = vi.fn<XhrRequestHookFunction>(() => {
          throw error;
        });
        const completionHook = vi.fn<XhrCustomAttributeFunction>();
        enableWithConfig({
          requestHook,
          applyCustomAttributesOnSpan: completionHook,
        });
        const diagSpy = vi.spyOn(instrumentation['_diag'], 'error');
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        const response = await doXhrRequest({ method: 'GET', url });

        expect(await response.json()).toEqual({ ok: true });
        const span = await waitForSpan(url);
        const endTime = performance.now();
        expect(requestHook).toHaveBeenCalledOnce();
        expect(diagSpy).toHaveBeenCalledWith('requestHook failed', error);
        expect(completionHook).toHaveBeenCalledOnce();
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBe(200);
        assertResourceRegistered({ span, url, startTime, endTime });
      });

      it('should run before trace headers are injected', async () => {
        const order: string[] = [];
        const inject = propagation.inject.bind(propagation);
        vi.spyOn(propagation, 'inject').mockImplementation((...args) => {
          order.push('inject');
          return inject(...args);
        });
        enableWithConfig({
          requestHook: () => {
            order.push('hook');
          },
        });

        await doXhrRequest({ method: 'GET', url: getUrlForPath('/api/get') });
        expect(order).toEqual(['hook', 'inject']);
      });

      it.each(['ignored', 'disabled'])(
        'should not invoke hooks for %s requests',
        async (mode) => {
          const url = getUrlForPath('/api/get');
          const requestHook = vi.fn<XhrRequestHookFunction>();
          const completionHook = vi.fn<XhrCustomAttributeFunction>();
          enableWithConfig({
            requestHook,
            applyCustomAttributesOnSpan: completionHook,
            ignoreUrls: mode === 'ignored' ? [url] : undefined,
          });
          if (mode === 'disabled') {
            instrumentation.disable();
          }

          const response = await doXhrRequest({ method: 'GET', url });
          expect(await response.json()).toEqual({ ok: true });
          expect(requestHook).not.toHaveBeenCalled();
          expect(completionHook).not.toHaveBeenCalled();
          expect(getXhrSpans()).toHaveLength(0);
        },
      );

      it('should invoke the hook for each send when an XHR is reused', async () => {
        const requestHook = vi.fn<XhrRequestHookFunction>();
        enableWithConfig({ requestHook });
        const url = getUrlForPath('/api/get');
        const { request } = await doXhrRequest({ method: 'GET', url });
        await new Promise<void>((resolve, reject) => {
          request.open('GET', url);
          request.onloadend = () => resolve();
          request.onerror = reject;
          request.send();
        });

        expect(requestHook).toHaveBeenCalledTimes(2);
        expect(requestHook.mock.calls[0]?.[1]).toBe(request);
        expect(requestHook.mock.calls[1]?.[1]).toBe(request);
        expect(requestHook.mock.calls[0]?.[0]).not.toBe(
          requestHook.mock.calls[1]?.[0],
        );
        await expect.poll(() => getXhrSpans()).toHaveLength(2);
      });
    });

    describe('shared fetch and XHR hooks', () => {
      let fetchInstrumentation: FetchInstrumentation;
      let originalFetch: typeof fetch;

      beforeAll(() => {
        originalFetch = globalThis.fetch;
      });

      afterEach(() => {
        fetchInstrumentation?.disable();
      });

      afterAll(() => {
        fetchInstrumentation.disable();
        globalThis.fetch = originalFetch;
      });

      it.each([200, 500])(
        'should accept the same callbacks for a response with status %i',
        async (status) => {
          const requestHook = vi.fn(
            (span: Span, request: Request | RequestInit | XMLHttpRequest) => {
              span.setAttribute('custom.start', true);
              if (request instanceof XMLHttpRequest) {
                request.setRequestHeader('foo', 'bar');
              } else if (request instanceof Request) {
                request.headers.set('foo', 'bar');
              } else {
                const headers = new Headers(request.headers);
                headers.set('foo', 'bar');
                request.headers = headers;
              }
            },
          );
          const applyCustomAttributesOnSpan = vi.fn(
            (
              span: Span,
              request: Request | RequestInit | XMLHttpRequest,
              result?: Response | FetchError,
            ) => {
              const responseStatus =
                request instanceof XMLHttpRequest
                  ? request.status
                  : result?.status;
              if (responseStatus !== undefined) {
                span.setAttribute('custom.status', responseStatus);
              }
            },
          );
          const hooks = { requestHook, applyCustomAttributesOnSpan };
          enableWithConfig(hooks);
          fetchInstrumentation = new FetchInstrumentation(hooks);
          fetchInstrumentation.enable();
          msWorker.use(
            http.get('/api/echo-headers.json', ({ request }) =>
              HttpResponse.json(
                { request: { headers: Object.fromEntries(request.headers) } },
                { status },
              ),
            ),
          );

          const url = getUrlForPath('/api/echo-headers.json');
          const fetchResponse = await fetch(url);
          const requestResponse = await fetch(new Request(url));
          const xhrResponse = await doXhrRequest({ method: 'GET', url });
          for (const response of [
            fetchResponse,
            requestResponse,
            xhrResponse,
          ]) {
            const headers = await assertPropagationHeaders(response);
            expect(headers['foo']).toBe('bar');
          }

          await expect
            .poll(() => inMemoryExporter.getFinishedSpans().length)
            .toBe(3);
          expect(requestHook).toHaveBeenCalledTimes(3);
          expect(applyCustomAttributesOnSpan).toHaveBeenCalledTimes(3);
          const calls = applyCustomAttributesOnSpan.mock.calls;
          expect(
            calls.filter((call) => call[2] instanceof Response),
          ).toHaveLength(2);
          const xhrCall = calls.find(
            (call) => call[1] instanceof XMLHttpRequest,
          );
          expect(xhrCall).toHaveLength(2);
          expect(xhrCall?.[1]).toBe(xhrResponse.request);
          expect(xhrCall?.[2]).toBeUndefined();
          for (const span of inMemoryExporter.getFinishedSpans()) {
            expect(span.attributes['custom.start']).toBe(true);
            expect(span.attributes['custom.status']).toBe(status);
          }
        },
      );
    });

    describe('trace propagation headers', () => {
      describe('without global propagator', () => {
        it('should not set trace propagation headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await doXhrRequest({ method: 'GET', url });

          await assertPropagationHeaders(response);
        });

        it('should keep custom headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await doXhrRequest({
            method: 'GET',
            url,
            headers: { foo: 'bar' },
          });
          const headers = await assertPropagationHeaders(response);

          expect(headers['foo']).toEqual('bar');
        });
      });

      describe('with the propagator passed to enable()', () => {
        it('injects with the propagator passed to enable()', async () => {
          const fake: TextMapPropagator = {
            inject: (_ctx, carrier, setter) =>
              setter?.set(carrier, 'x-test', '1'),
            extract: (ctx) => ctx,
            fields: () => ['x-test'],
          };
          propagation.setGlobalPropagator(
            new B3Propagator({ injectEncoding: B3InjectEncoding.MULTI_HEADER }),
          );
          onTestFinished(() => propagation.disable());
          instrumentation?.disable();
          instrumentation = new XhrInstrumentation();
          enableForTest(instrumentation, { propagator: fake });

          const url = getUrlForPath('/api/echo-headers.json');
          const response = await doXhrRequest({ method: 'GET', url });
          const headers = await assertPropagationHeaders(response);

          expect(headers['x-test']).toEqual('1');
          expect(headers[X_B3_TRACE_ID]).toBeUndefined();
        });

        it('injects into a Headers carrier and sets each entry on the request', async () => {
          const carriers: unknown[] = [];
          const fake: TextMapPropagator = {
            inject: (_ctx, carrier, setter) => {
              carriers.push(carrier);
              setter?.set(carrier, 'x-test', '1');
              setter?.set(carrier, 'x-other', '2');
            },
            extract: (ctx) => ctx,
            fields: () => ['x-test', 'x-other'],
          };
          instrumentation?.disable();
          instrumentation = new XhrInstrumentation();
          enableForTest(instrumentation, { propagator: fake });

          const url = getUrlForPath('/api/echo-headers.json');
          const response = await doXhrRequest({ method: 'GET', url });
          const headers = await assertPropagationHeaders(response);

          expect(carriers).toHaveLength(1);
          expect(carriers[0]).toBeInstanceOf(Headers);
          expect(headers['x-test']).toEqual('1');
          expect(headers['x-other']).toEqual('2');
        });
      });

      describe('with global propagator', () => {
        beforeAll(() => {
          propagation.setGlobalPropagator(
            new B3Propagator({
              injectEncoding: B3InjectEncoding.MULTI_HEADER,
            }),
          );
        });

        afterAll(() => {
          propagation.disable();
        });

        it('should set trace propagation headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await doXhrRequest({ method: 'GET', url });
          const span = await waitForSpan(url);

          await assertPropagationHeaders(response, span);
        });
      });
    });

    // ServiceWorker request interception occurs before CORS preflight requests
    // are made. If a request is handled by the SW, it won't cause a preflight
    // (at least not on the page – if the SW makes its own "real" request while
    // responding to the fetch event, that request may very well require CORS &
    // preflight, but that would be happening within the SW, not the page.)
    //
    // However, as far as the instrumentation behavior, there aren't much that
    // we need to specifically unit test in relation to CORS and preflights,
    // since preflight requests are completely transparent, the instrumentation
    // code could not detect that it happened, let alone report on its timing:
    // https://github.com/open-telemetry/opentelemetry-js/issues/5122
    //
    // So the purpose of this test module is mostly just to test the configs
    // related to CORS requests.
    describe('cross origin requests', () => {
      it('should not break for CORS requests', async () => {
        const url = 'http://example.com/api/status.json';
        const startTime = performance.now();
        await doXhrRequest({ method: 'GET', url }).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        const endTime = performance.now();
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual('example.com');
        expect(span.attributes[ATTR_SERVER_PORT]).toEqual(80);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);

        // Context has been registered for the resource
        assertResourceRegistered({ span, url, startTime, endTime });
      });

      describe('with propagateTraceHeaderCorsUrls configuration', () => {
        describe('without global propagator', () => {
          it('should not set trace propagation headers with no `propagateTraceHeaderCorsUrls`', async () => {
            const url = 'http://example.com/api/echo-headers.json';
            const response = await doXhrRequest({ method: 'GET', url });

            await assertPropagationHeaders(response);
          });

          it('should not set trace propagation headers even with with `propagateTraceHeaderCorsUrls`', async () => {
            enableWithConfig({
              propagateTraceHeaderCorsUrls: [/example.com/],
            });
            const url = 'http://example.com/api/echo-headers.json';
            const response = await doXhrRequest({ method: 'GET', url });

            await assertPropagationHeaders(response);
          });
        });

        describe('with global propagator', () => {
          beforeAll(() => {
            propagation.setGlobalPropagator(
              new B3Propagator({
                injectEncoding: B3InjectEncoding.MULTI_HEADER,
              }),
            );
          });

          afterAll(() => {
            propagation.disable();
          });

          it('should not set trace propagation headers with no `propagateTraceHeaderCorsUrls`', async () => {
            const url = 'http://example.com/api/echo-headers.json';
            const response = await doXhrRequest({ method: 'GET', url });

            await assertPropagationHeaders(response);
          });

          it('should not set trace propagation headers even with with `propagateTraceHeaderCorsUrls`', async () => {
            enableWithConfig({
              propagateTraceHeaderCorsUrls: [/example.com/],
            });
            const url = 'http://example.com/api/echo-headers.json';
            const response = await doXhrRequest({ method: 'GET', url });

            const span = await waitForSpan(url);
            await assertPropagationHeaders(response, span);
          });

          it('should not call the propagator when propagation is skipped', async () => {
            const injectSpy = vi.spyOn(propagation, 'inject');
            const url = 'http://example.com/api/echo-headers.json';
            await doXhrRequest({ method: 'GET', url });

            expect(injectSpy).not.toHaveBeenCalled();
          });
        });
      });
    });
  });
});
