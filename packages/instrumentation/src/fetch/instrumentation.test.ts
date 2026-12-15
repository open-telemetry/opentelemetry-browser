/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TextMapPropagator } from '@opentelemetry/api';
import { propagation, SpanKind, SpanStatusCode } from '@opentelemetry/api';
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
import { delay, HttpResponse, http } from 'msw';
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
  setupTestDiagLogger,
  setupTestSpanExporter,
} from '#utils/test';
import { FetchInstrumentation } from './instrumentation.ts';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from './semconv.ts';
import type {
  FetchCustomAttributeFunction,
  FetchError,
  FetchInstrumentationConfig,
} from './types.ts';

const VITEST_SERVER_URL = new URL(location.href);
const VITEST_SERVER_NAME = VITEST_SERVER_URL.hostname;
const VITEST_SERVER_PORT = parseInt(VITEST_SERVER_URL.port, 10);
const originalFetchFunction = globalThis.fetch;
const networkContextRegistry = getNetworkContextRegistry();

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
  http.get('/api/slow', async () => {
    await delay(200);
    return HttpResponse.json({ ok: true });
  }),
  http.get(`${location.origin}/test.wasm`, () => {
    // Minimal valid WASM binary: magic number + version only.
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ]);
    return new HttpResponse(wasmBytes, {
      headers: { 'Content-Type': 'application/wasm' },
    });
  }),
  http.get('/no-such-path', () => {
    return new HttpResponse(null, { status: 404 });
  }),
  http.get('/boom', () => {
    return new HttpResponse(null, { status: 500 });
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
  http.get('/api/broken-stream', () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial'));
        setTimeout(() => controller.error(new Error('stream broke')), 10);
      },
    });

    return new HttpResponse(stream, { status: 200 });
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

describe('FetchInstrumentation', () => {
  let inMemoryExporter: InMemorySpanExporter;
  let instrumentation: FetchInstrumentation;

  const msWorker = setupWorker(...handlers);

  // The browser relays a mocked stream's error from the Service Worker to the
  // page as an unhandled rejection independent of our own promise chain, and it
  // can land after the test that triggered it has already finished. Suppress it
  // for the whole file rather than around a single test, so the listener always
  // outlives the rejection.
  const suppressBrokenStreamRejection = (e: PromiseRejectionEvent) => {
    if (
      e.reason instanceof TypeError &&
      e.reason.message === 'Failed to fetch'
    ) {
      e.preventDefault();
    }
  };

  beforeAll(async () => {
    window.addEventListener(
      'unhandledrejection',
      suppressBrokenStreamRejection,
    );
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
    window.removeEventListener(
      'unhandledrejection',
      suppressBrokenStreamRejection,
    );
  });

  const getUrlForPath = (path: string) => {
    const url = new URL(path, location.href);
    return url.href;
  };

  const scopeName = '@opentelemetry/browser-instrumentation/fetch';
  const getFetchSpans = () =>
    inMemoryExporter
      .getFinishedSpans()
      .filter((span) => span.instrumentationScope.name === scopeName);

  const waitForSpan = async (
    url: string,
    timeoutMs = 1000,
  ): Promise<ReturnType<typeof getFetchSpans>[0]> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const spans = getFetchSpans();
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

  const assertPropagationHeaders = async (
    response: Response,
    span?: ReadableSpan,
  ): Promise<Record<string, string>> => {
    const { request } = await response.json();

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
      globalThis.fetch = originalFetchFunction;
    });

    it('should wrap global fetch at the first enable(), not when instantiated', () => {
      instrumentation = new FetchInstrumentation();
      expect(globalThis.fetch).toBe(originalFetchFunction);
      expect(instrumentation.isEnabled()).toBe(false);

      enableForTest(instrumentation);
      expect(instrumentation.isEnabled()).toBe(true);
      expect(globalThis.fetch).not.toBe(originalFetchFunction);
    });

    it('should keep a wrapper added on top of ours working across disable and enable', async () => {
      instrumentation = new FetchInstrumentation();
      enableForTest(instrumentation);
      const ours = globalThis.fetch;
      let thirdPartyCalls = 0;
      globalThis.fetch = function (this: typeof globalThis, ...args) {
        thirdPartyCalls += 1;
        return ours.apply(this, args);
      };
      const offUrl = getUrlForPath('/api/get?phase=off');
      const onUrl = getUrlForPath('/api/get?phase=on');

      instrumentation.disable();
      await fetch(offUrl);
      expect(thirdPartyCalls).toBe(1);

      instrumentation.enable();
      await fetch(onUrl);
      await waitForSpan(onUrl);
      expect(thirdPartyCalls).toBe(2);
      // A fetch span ends when the body has fully downloaded, which is after
      // `await fetch()` returns. So wait for the later span, then check both.
      expect(
        getFetchSpans().map((span) => span.attributes[ATTR_URL_FULL]),
      ).toEqual([onUrl]);
    });

    it('should not patch or emit when constructed but not enabled, until enable()', async () => {
      instrumentation = new FetchInstrumentation();
      const url = getUrlForPath('/api/get');

      await fetch(url);
      expect(globalThis.fetch).toBe(originalFetchFunction);
      expect(getFetchSpans()).toHaveLength(0);

      enableForTest(instrumentation);
      await fetch(url);
      await waitForSpan(url);
      expect(getFetchSpans()).toHaveLength(1);
    });

    it('should not unwrap global fetch when disabled', () => {
      expect(globalThis.fetch).toBe(originalFetchFunction);
      instrumentation = new FetchInstrumentation();
      enableForTest(instrumentation);
      expect(globalThis.fetch).not.toBe(originalFetchFunction);
      instrumentation.disable();
      expect(globalThis.fetch).not.toBe(originalFetchFunction);
    });

    it('should not re-wrap global fetch across a disable/enable cycle', () => {
      instrumentation = new FetchInstrumentation();
      enableForTest(instrumentation);
      const wrappedFetch = globalThis.fetch;

      instrumentation.disable();
      instrumentation.enable();

      // Re-wrapping would stack a layer that, with no unwrap available, could
      // never be removed.
      expect(globalThis.fetch).toBe(wrappedFetch);
    });

    it('should stop and resume emitting spans across a disable/enable cycle', async () => {
      instrumentation = new FetchInstrumentation();
      enableForTest(instrumentation);
      const offUrl = getUrlForPath('/api/get?phase=off');
      const onUrl = getUrlForPath('/api/get?phase=on');

      instrumentation.disable();
      await fetch(offUrl);

      instrumentation.enable();
      await fetch(onUrl);
      await waitForSpan(onUrl);
      // A fetch span ends when the body has fully downloaded, which is after
      // `await fetch()` returns. So wait for the later span, then check both.
      expect(
        getFetchSpans().map((span) => span.attributes[ATTR_URL_FULL]),
      ).toEqual([onUrl]);
    });

    describe('when the fetch slot is non-writable', () => {
      afterEach(() => {
        Object.defineProperty(globalThis, 'fetch', {
          value: originalFetchFunction,
          writable: true,
          configurable: true,
        });
      });

      it('should still patch fetch', () => {
        // `_wrap` redefines the slot, so `writable: false` alone does not block it.
        Object.defineProperty(globalThis, 'fetch', {
          value: originalFetchFunction,
          writable: false,
          configurable: true,
        });

        instrumentation = new FetchInstrumentation();
        enableForTest(instrumentation);

        expect(globalThis.fetch).not.toBe(originalFetchFunction);
        expect(instrumentation.isEnabled()).toBe(true);
      });
    });

    describe('when the fetch property cannot be wrapped', () => {
      // Simulate the production failure mode (third-party scripts locking
      // `globalThis.fetch` via `Object.defineProperty` with `writable: false,
      // configurable: false`) by stubbing `_wrap` to throw the same TypeError
      // the browser would throw. We stub the method rather than actually
      // locking the property because a non-configurable slot is irreversible
      // within a realm, and the outer `afterEach` restores `globalThis.fetch`
      // via assignment, which would itself throw.
      const wrapError = new TypeError(
        "Cannot assign to read only property 'fetch' of object '[object Window]'",
      );

      let wrapSpy: MockInstance;

      beforeEach(() => {
        instrumentation = new FetchInstrumentation();
        // Shadows the inherited prototype method with an own property.
        wrapSpy = vi.spyOn(instrumentation, '_wrap').mockImplementation(() => {
          throw wrapError;
        });
      });

      it('should not throw when _wrap fails', () => {
        expect(() => enableForTest(instrumentation)).not.toThrow();
      });

      it('should leave fetch unwrapped when _wrap fails', () => {
        enableForTest(instrumentation);
        expect(globalThis.fetch).toBe(originalFetchFunction);
      });

      it('should not retry _wrap after it fails', () => {
        enableForTest(instrumentation);
        expect(() => instrumentation.enable()).not.toThrow();
        instrumentation.enable();

        expect(wrapSpy).toHaveBeenCalledTimes(1);
        expect(instrumentation.isEnabled()).toBe(false);
      });

      it('should log an error with the descriptive error', () => {
        const { error } = setupTestDiagLogger();
        enableForTest(instrumentation);

        // Component loggers forward to `diag.error(namespace, message, error)`.
        const loggedError = error.mock.calls[0]?.[2] as Error | undefined;
        expect(loggedError?.message).toBe(
          `Failed to patch globalThis.fetch: ${wrapError.message}`,
        );
        expect(loggedError?.cause).toBe(wrapError);
      });
    });
  });

  describe('instrumentation', () => {
    // Each call creates a new instance that wraps fetch again on top of the old
    // wrapper. Earlier layers are disabled and pass calls through.
    const enableWithConfig = (config?: FetchInstrumentationConfig) => {
      instrumentation?.disable();
      instrumentation = new FetchInstrumentation(config);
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
      const result = await fetch(url).then((r) => r.json());

      // inject is called
      expect(injectSpy).toHaveBeenCalled();
      expect(result).toEqual({ ok: true });
      injectSpy.mockReset();
    });

    it('should create spans for GET requests', async () => {
      const url = getUrlForPath('/api/get');
      const startTime = performance.now();
      await fetch(url).then((r) => r.json());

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
      await fetch(url, { method: 'post', body: 'body_content' }).then((r) =>
        r.json(),
      );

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
      await fetch(url, { method: 'PROPFIND' });

      const span = await waitForSpan(url);
      expect(span.name).toBe('HTTP');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('_OTHER');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe(
        'PROPFIND',
      );
    });

    it('should normalize lowercase known methods case-insensitively', async () => {
      const url = getUrlForPath('/api/method');
      await fetch(url, { method: 'patch' });

      const span = await waitForSpan(url);
      expect(span.name).toBe('PATCH');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('PATCH');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe('patch');
    });

    it('should use a configured method as the span name', async () => {
      enableWithConfig({ knownMethods: ['PROPFIND'] });
      const url = getUrlForPath('/api/method');
      await fetch(url, { method: 'PROPFIND' });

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
      await fetch(url, { method: 'propfind' });

      const span = await waitForSpan(url);
      expect(span.name).toBe('PROPFIND');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('PROPFIND');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe(
        'propfind',
      );
    });

    it('should record the implicit GET when the known list is empty', async () => {
      enableWithConfig({ knownMethods: [] });
      const url = getUrlForPath('/api/get');
      await fetch(url);

      const span = await waitForSpan(url);
      expect(span.name).toBe('HTTP');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toBe('_OTHER');
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL]).toBe('GET');
    });

    it('should create spans for QUERY requests', async () => {
      const url = getUrlForPath('/api/method');
      const startTime = performance.now();
      await fetch(url, { method: 'QUERY' }).then((r) => r.json());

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

    it('should record the exception for failed requests', async () => {
      const url = getUrlForPath('/api/error');
      const startTime = performance.now();
      await fetch(url);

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
      // We know this is goint to throw
      try {
        const response = await fetch(url);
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
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('TypeError');

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should not record an error when the request is intentionally aborted', async () => {
      const url = getUrlForPath('/api/get');
      const startTime = performance.now();
      const controller = new AbortController();
      const fetchPromise = fetch(url, { signal: controller.signal });
      controller.abort();
      await expect(fetchPromise).rejects.toThrow();

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
      expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
      expect(span.status.code).toEqual(SpanStatusCode.UNSET);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it.each([
      ['a string', 'cancel'],
      ['an Error', new Error('cancel')],
    ])(
      'should not record an error when the request is aborted with %s reason',
      async (_, reason) => {
        const url = getUrlForPath('/api/get');
        const controller = new AbortController();
        const fetchPromise = fetch(url, { signal: controller.signal });
        controller.abort(reason);
        await expect(fetchPromise).rejects.toBe(reason);

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
        expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
        expect(span.status.code).toEqual(SpanStatusCode.UNSET);
      },
    );

    it('should not record an error when a Request is aborted with a custom reason', async () => {
      const url = getUrlForPath('/api/get');
      const controller = new AbortController();
      const fetchPromise = fetch(
        new Request(url, { signal: controller.signal }),
      );
      controller.abort(new Error('cancel'));
      await expect(fetchPromise).rejects.toThrow('cancel');

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
      expect(span.status.code).toEqual(SpanStatusCode.UNSET);
    });

    it.each([
      ['a string', 'cancel'],
      ['an Error', new Error('cancel')],
    ])(
      'should not record an error when the body read is aborted with %s reason',
      async (_, reason) => {
        const url = getUrlForPath('/api/stream');
        const controller = new AbortController();
        const response = await fetch(url, { signal: controller.signal });
        controller.abort(reason);
        await expect(response.text()).rejects.toBe(reason);

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);
        expect(span.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
        expect(span.status.code).toEqual(SpanStatusCode.UNSET);
      },
    );

    it('should record an error with error.type _OTHER when the body read rejects with a string', async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error('boom');
        },
      });
      globalThis.fetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(body));
      onTestFinished(() => {
        globalThis.fetch = originalFetchFunction;
      });
      enableWithConfig();
      const url = getUrlForPath('/api/get');

      await fetch(url);

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('_OTHER');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
    });

    it.each([
      ['a string', 'boom'],
      ['null', null],
    ])(
      'should record an error with error.type _OTHER when fetch rejects with %s',
      async (_, reason) => {
        const applyCustomAttributesOnSpan = vi.fn();
        globalThis.fetch = vi.fn<typeof fetch>().mockRejectedValue(reason);
        onTestFinished(() => {
          globalThis.fetch = originalFetchFunction;
        });
        enableWithConfig({ applyCustomAttributesOnSpan });
        const url = getUrlForPath('/api/get');

        await expect(fetch(url)).rejects.toBe(reason);

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
        expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('_OTHER');
        expect(span.status.code).toEqual(SpanStatusCode.ERROR);
        expect(applyCustomAttributesOnSpan).toHaveBeenCalledOnce();
      },
    );

    it('should record an error when fetch rejects with a value other than the abort reason', async () => {
      globalThis.fetch = vi
        .fn<typeof fetch>()
        .mockRejectedValue('network down');
      onTestFinished(() => {
        globalThis.fetch = originalFetchFunction;
      });
      enableWithConfig();
      const url = getUrlForPath('/api/get');
      const controller = new AbortController();
      controller.abort('cancel');

      await expect(fetch(url, { signal: controller.signal })).rejects.toBe(
        'network down',
      );

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('_OTHER');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
    });

    it('should record error.type as a string when the rejection name is not a string', async () => {
      const reason = { name: 42 };
      globalThis.fetch = vi.fn<typeof fetch>().mockRejectedValue(reason);
      onTestFinished(() => {
        globalThis.fetch = originalFetchFunction;
      });
      enableWithConfig();
      const url = getUrlForPath('/api/get');

      await expect(fetch(url)).rejects.toBe(reason);

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('42');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
    });

    it('should record an error with error.type _OTHER when ending the span on error fails', async () => {
      const { error } = setupTestDiagLogger();
      const reason = {
        get name(): string {
          throw new Error('boom');
        },
      };
      globalThis.fetch = vi.fn<typeof fetch>().mockRejectedValue(reason);
      onTestFinished(() => {
        globalThis.fetch = originalFetchFunction;
      });
      enableWithConfig();
      const url = getUrlForPath('/api/get');

      await expect(fetch(url)).rejects.toBe(reason);

      // Span is exported
      const span = await waitForSpan(url);
      expect(error).toHaveBeenCalled();
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('_OTHER');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);
    });

    it('should record an error when the request is aborted by AbortSignal.timeout', async () => {
      const url = getUrlForPath('/api/slow');
      const startTime = performance.now();
      const fetchPromise = fetch(url, { signal: AbortSignal.timeout(10) });
      await expect(fetchPromise).rejects.toThrow();

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('TimeoutError');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('should record the real status and an error when the body stream fails mid-read', async () => {
      const url = getUrlForPath('/api/broken-stream');
      const startTime = performance.now();
      const response = await fetch(url);
      await expect(response.text()).rejects.toThrow();

      // Span is exported
      const span = await waitForSpan(url);
      const endTime = performance.now();
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(200);
      expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('TypeError');
      expect(span.status.code).toEqual(SpanStatusCode.ERROR);

      // Context has been registered for the resource
      assertResourceRegistered({ span, url, startTime, endTime });
    });

    it('204 (No Content) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-204');
      await fetch(url);

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(204);
    });

    it('205 (Reset Content) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-205');
      await fetch(url);

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(205);
    });

    it('304 (Not Modified) will correctly end the span', async () => {
      const url = getUrlForPath('/null-body-304');
      await fetch(url);

      // Span is exported
      const span = await waitForSpan(url);
      expect(span.name).toBe('GET');
      expect(span.kind).toEqual(SpanKind.CLIENT);
      expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
      expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
      expect(span.attributes[ATTR_SERVER_ADDRESS]).toEqual(VITEST_SERVER_NAME);
      expect(span.attributes[ATTR_SERVER_PORT]).toEqual(VITEST_SERVER_PORT);
      expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(304);
    });

    it('should return a Promise<Response> compatible with WebAssembly.compileStreaming', async () => {
      // Some web APIs do brand checks to ensure they are working with native objects.
      // compileStreaming checks that the argument is a native Response, and will throw if it isn't.
      // WebAssembly.compileStreaming requires a native Response from fetch.
      const module = await WebAssembly.compileStreaming(
        fetch(`${location.origin}/test.wasm`),
      );
      expect(module instanceof WebAssembly.Module).toBeTruthy();
    });

    describe('with sanitizeUrl configuration', () => {
      beforeEach(() => {
        enableWithConfig({ sanitizeUrl: defaultSanitizeUrl });
      });

      it('should create spans for GET requests', async () => {
        const url = getUrlForPath('/api/get?api_key=secret&normal=value');
        const startTime = performance.now();
        await fetch(url).then((r) => r.json());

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
        await fetch(url);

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

        const result = await callWithTracingSuppressed(() => fetch(url)).then(
          (r) => r.json(),
        );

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
        instrumentation = new FetchInstrumentation();
        enableForTest(instrumentation, { propagator: fake });
        const url = getUrlForPath('/api/echo-headers.json');

        const response = await callWithTracingSuppressed(() => fetch(url));
        const { request } = await response.json();

        expect(request.headers['x-test']).toBeUndefined();
      });

      it('should pass the arguments to the wrapped fetch unchanged', async () => {
        const wrapped = vi.fn<typeof fetch>().mockResolvedValue(new Response());
        globalThis.fetch = wrapped;
        onTestFinished(() => {
          globalThis.fetch = originalFetchFunction;
        });
        enableWithConfig();
        const request = new Request(getUrlForPath('/api/get'));
        const init: RequestInit = { headers: { foo: 'bar' } };

        await callWithTracingSuppressed(() => fetch(request, init));

        expect(wrapped).toHaveBeenCalledOnce();
        expect(wrapped.mock.calls[0]?.[0]).toBe(request);
        expect(wrapped.mock.calls[0]?.[1]).toBe(init);
      });

      it('should instrument requests made after suppression ends', async () => {
        const url = getUrlForPath('/api/get');

        await callWithTracingSuppressed(() => fetch(url));
        await fetch(url);

        await waitForSpan(url);
        expect(getFetchSpans()).toHaveLength(1);
      });
    });

    describe('with measureRequestSize configuration', () => {
      it('should not measure the size if not set', async () => {
        const url = getUrlForPath('/api/post');
        await fetch(url, { method: 'post', body: 'body_content' }).then((r) =>
          r.json(),
        );

        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toBeUndefined();
      });

      it('should not measure the size if set to false', async () => {
        enableWithConfig({ measureRequestSize: false });
        const url = getUrlForPath('/api/post');
        await fetch(url, { method: 'post', body: 'body_content' }).then((r) =>
          r.json(),
        );

        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toBeUndefined();
      });

      describe('with measureRequestSize set to true', () => {
        beforeEach(() => {
          enableWithConfig({ measureRequestSize: true });
        });

        it('should measure the size with URL and init object', async () => {
          const body = 'body_content';
          const url = getUrlForPath('/api/post');
          await fetch(url, { method: 'post', body }).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });

        it('should measure the size with url and init object with a body stream', async () => {
          const url = getUrlForPath('/api/post');
          const body = JSON.stringify({ hello: 'world' });
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start: (controller) => {
              controller.enqueue(encoder.encode(body));
              controller.close();
            },
            cancel: (controller) => {
              controller.close();
            },
          });
          await fetch(url, {
            method: 'post',
            headers: { 'Content-Type': 'application/json' },
            body: stream,
            // @ts-expect-error this is required IRL but missing on the current TS definition
            // https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests#half_duplex
            duplex: 'half',
          }).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });

        it('should measure the size with a Request object', async () => {
          const body = JSON.stringify({ hello: 'world' });
          const url = getUrlForPath('/api/post');
          await fetch(
            new Request(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body,
            }),
          ).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });

        it('should measure the size with a Request object and a URLSearchParams body', async () => {
          const body = new URLSearchParams({ hello: 'world' });
          const url = getUrlForPath('/api/post');
          await fetch(
            new Request(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body,
            }),
          ).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            'hello=world'.length,
          );
        });

        it('should measure the body size with a Request and an init object', async () => {
          const body = 'body_content';
          const url = getUrlForPath('/api/post');
          await fetch(new Request(url, { method: 'post', body }), {}).then(
            (r) => r.json(),
          );

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });

        it('should measure the body size of the init object when it overrides the Request body', async () => {
          const body = 'body_content';
          const url = getUrlForPath('/api/post');
          await fetch(new Request(url, { method: 'post', body: 'request' }), {
            body,
          }).then((r) => r.json());

          const span = await waitForSpan(url);
          expect(span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE]).toEqual(
            body.length,
          );
        });
      });
    });

    describe('with applyCustomAttributesOnSpan configuration', () => {
      it('should not break fetch or instrumentation of throws', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: () => {
            throw new Error('boom');
          },
        });
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        await fetch(url).then((r) => r.json());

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
        await fetch(url).then((r) => r.json());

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
        await fetch(url);

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toEqual(299);
        expect(span.status).toEqual({
          code: SpanStatusCode.ERROR,
          message: 'custom',
        });
        expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('custom');
      });

      it('should run after the instrumentation sets the error type for network errors', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span) => {
            span.setAttribute(ATTR_ERROR_TYPE, 'custom');
          },
        });
        const url = getUrlForPath('/api/network-error');
        await expect(fetch(url)).rejects.toThrow();

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE]).toBeUndefined();
        expect(span.status.code).toEqual(SpanStatusCode.ERROR);
        expect(span.attributes[ATTR_ERROR_TYPE]).toEqual('custom');
      });

      it('should be able to acces to Request and Response', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span, req, res) => {
            const reqHeaders = req.headers as Headers;
            const resHeaders = (res as Response).headers;

            // Set some attribs to do expectations later
            span.setAttribute('has.req.access', reqHeaders instanceof Headers);
            span.setAttribute('has.res.access', resHeaders instanceof Headers);
            span.setAttribute('req.header.foo', reqHeaders.get('foo') || '');
            span.setAttribute(
              'res.header.ctype',
              resHeaders.get('content-type') || '',
            );
            /*
            Note: this confirms that nothing *in the instrumentation code*
            consumed the response body; it doesn't guarantee that the response
            object passed to the `applyCustomAttributes` hook will always have
            a consumable body – in fact, this is typically *not* the case:

            ```js
            // user code:
            let response = await fetch("foo");
            let json = await response.json(); // <- user code consumes the body on `response`
            // ...

            {
              // ...this is called sometime later...
              applyCustomAttributes(span, request, response) {
                // too late!
                response.bodyUsed // => true
              }
            }
            ```

            See https://github.com/open-telemetry/opentelemetry-js/pull/5281
          */
            span.setAttribute('res.body.used', (res as Response).bodyUsed);
          },
        });
        const url = getUrlForPath('/api/get');
        await fetch(url, { headers: { foo: 'bar' } });

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['has.req.access']).toEqual(true);
        expect(span.attributes['has.res.access']).toEqual(true);
        expect(span.attributes['req.header.foo']).toEqual('bar');
        expect(span.attributes['res.header.ctype']).toEqual('application/json');
        expect(span.attributes['res.body.used']).toEqual(false);
      });

      it('should pass the response status and the stream error as cause when the body stream fails mid-read', async () => {
        const streamError = new Error('stream broke');
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('partial'));
            setTimeout(() => controller.error(streamError), 10);
          },
        });
        globalThis.fetch = vi
          .fn<typeof fetch>()
          .mockResolvedValue(new Response(stream, { status: 200 }));
        onTestFinished(() => {
          globalThis.fetch = originalFetchFunction;
        });
        const applyCustomAttributesOnSpan =
          vi.fn<FetchCustomAttributeFunction>();
        enableWithConfig({ applyCustomAttributesOnSpan });
        const url = getUrlForPath('/stubbed-broken-stream');
        const response = await fetch(url);
        // Chromium rejects `text()` with its own TypeError, not the stream error.
        await expect(response.text()).rejects.toThrow();

        // Span is exported
        await waitForSpan(url);
        expect(applyCustomAttributesOnSpan).toHaveBeenCalledOnce();
        const result = applyCustomAttributesOnSpan.mock.calls[0]?.[2] as
          | FetchError
          | undefined;
        expect(result?.status).toBe(response.status);
        expect(result?.cause).toBe(streamError);
      });

      it('should pass the rejection value itself when fetch rejects', async () => {
        const networkError = new TypeError('Failed to fetch', {
          cause: new Error('connection reset'),
        });
        const networkErrorCause = networkError.cause;
        globalThis.fetch = vi
          .fn<typeof fetch>()
          .mockRejectedValue(networkError);
        onTestFinished(() => {
          globalThis.fetch = originalFetchFunction;
        });
        const applyCustomAttributesOnSpan =
          vi.fn<FetchCustomAttributeFunction>();
        enableWithConfig({ applyCustomAttributesOnSpan });
        const url = getUrlForPath('/stubbed-network-error');
        await expect(fetch(url)).rejects.toBe(networkError);

        // Span is exported
        await waitForSpan(url);
        expect(applyCustomAttributesOnSpan).toHaveBeenCalledOnce();
        expect(applyCustomAttributesOnSpan.mock.calls[0]?.[2]).toBe(
          networkError,
        );
        expect(networkError.cause).toBe(networkErrorCause);
      });

      // https://github.com/open-telemetry/opentelemetry-js/pull/5281
      it('should not be able to access the response body if already consumed', async () => {
        enableWithConfig({
          applyCustomAttributesOnSpan: (span, _req, res) => {
            span.setAttribute('res.body.used', (res as Response).bodyUsed);
          },
        });
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        await fetch(url).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        const endTime = performance.now();
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['res.body.used']).toEqual(true);

        // Context has been registered for the resource
        assertResourceRegistered({ span, url, startTime, endTime });
      });
    });

    describe('with requestHook configuration', () => {
      it('should be able to set attributes on the span', async () => {
        enableWithConfig({
          requestHook: (span) => {
            span.setAttribute('custom.foo', 'bar');
          },
        });
        const url = getUrlForPath('/api/get');
        const startTime = performance.now();
        await fetch(url).then((r) => r.json());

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

      it('should be able to modify headers with a string param', async () => {
        enableWithConfig({
          requestHook: (span, req) => {
            const isInitObj =
              typeof req === 'object' && !(req instanceof Request);
            span.setAttribute('is.req.init', isInitObj);
            // @ts-expect-error -- read only prop in types
            req.headers = { foo: 'bar' };
          },
        });
        const url = getUrlForPath('/api/echo-headers.json');
        const { request } = await fetch(url).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['is.req.init']).toEqual(true);
        expect(request.headers.foo).toEqual('bar');
      });

      it('should be able to modify headers with a a url and RequestInit param', async () => {
        enableWithConfig({
          requestHook: (span, req) => {
            const isInitObj =
              typeof req === 'object' && !(req instanceof Request);
            span.setAttribute('is.req.init', isInitObj);
            // @ts-expect-error -- possibly null and property not in type
            req.headers.foo = 'bar';
          },
        });
        const url = getUrlForPath('/api/echo-headers.json');
        const { request } = await fetch(url, { headers: { baz: 'quux' } }).then(
          (r) => r.json(),
        );

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['is.req.init']).toEqual(true);
        expect(request.headers.foo).toEqual('bar');
        expect(request.headers.baz).toEqual('quux');
      });

      it('should be able to modify headers with a Request param', async () => {
        enableWithConfig({
          requestHook: (span, req) => {
            span.setAttribute('is.req', req instanceof Request);
            (req as Request).headers.set('foo', 'bar');
          },
        });
        const url = getUrlForPath('/api/echo-headers.json');
        const { request } = await fetch(
          new Request(url, { headers: { baz: 'quux' } }),
        ).then((r) => r.json());

        // Span is exported
        const span = await waitForSpan(url);
        expect(span.name).toBe('GET');
        expect(span.kind).toEqual(SpanKind.CLIENT);
        expect(span.attributes[ATTR_HTTP_REQUEST_METHOD]).toEqual('GET');
        expect(span.attributes[ATTR_URL_FULL]).toEqual(url);
        expect(span.attributes['is.req']).toEqual(true);
        expect(request.headers.foo).toEqual('bar');
        expect(request.headers.baz).toEqual('quux');
      });
    });

    describe('trace propagation headers', () => {
      describe('without global propagator', () => {
        it('should not set trace propagation headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url);

          await assertPropagationHeaders(response);
        });

        it('should not set trace propagation headers with a Request object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(new Request(url));

          await assertPropagationHeaders(response);
        });

        it('should keep custom headers with a request object and a headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(
            new Request(url, { headers: new Headers({ foo: 'bar' }) }),
          );
          const headers = await assertPropagationHeaders(response);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers with url, untyped request object and untyped headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, { headers: { foo: 'bar' } });
          const headers = await assertPropagationHeaders(response);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers with url, untyped request object and typed (Map) headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, {
            // @ts-expect-error relies on implicit coercion
            headers: new Map().set('foo', 'bar'),
          });
          const headers = await assertPropagationHeaders(response);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers with url, untyped request object and tuple array headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, {
            headers: [
              ['foo', 'bar'],
              ['content-type', 'application/json'],
            ],
          });
          const headers = await assertPropagationHeaders(response);

          expect(headers['foo']).toEqual('bar');
          expect(headers['content-type']).toEqual('application/json');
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
          instrumentation = new FetchInstrumentation();
          enableForTest(instrumentation, { propagator: fake });

          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url);
          const headers = await assertPropagationHeaders(response);

          expect(headers['x-test']).toEqual('1');
          expect(headers[X_B3_TRACE_ID]).toBeUndefined();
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
          const response = await fetch(url);
          const span = await waitForSpan(url);

          await assertPropagationHeaders(response, span);
        });

        it('should set trace propagation headers with a Request object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(new Request(url));
          const span = await waitForSpan(url);

          await assertPropagationHeaders(response, span);
        });

        it('should keep custom headers from init overrides when first arg is a Request object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(
            new Request(url, { headers: { foo: 'bar' } }),
          );
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers from init overrides with typed Headers when first arg is a Request object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(
            new Request(url, { headers: new Headers({ foo: 'bar' }) }),
          );
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
        });

        it('should merge headers from Request and init overrides with init taking precedence', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(
            new Request(url, {
              headers: {
                'x-from-request': 'request-value',
                shared: 'from-request',
              },
            }),
            {
              headers: {
                'x-from-init': 'init-value',
                shared: 'from-init',
              },
            },
          );
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          // XXX: check if original implementation actually merges
          // expect(headers['x-from-request']).toEqual('request-value');
          expect(headers['x-from-init']).toEqual('init-value');
          expect(headers['shared']).toEqual('from-init');
        });

        it('should keep custom headers with url, untyped request object and typed (Headers) headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, {
            headers: new Headers({ foo: 'bar' }),
          });
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers with url, untyped request object and untyped headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, { headers: { foo: 'bar' } });
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
        });

        it('should not write trace propagation headers onto the init object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const callerHeaders = { foo: 'bar' };
          const init: RequestInit = { headers: callerHeaders };
          const response = await fetch(url, init);
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
          expect(init.headers).toBe(callerHeaders);
          expect(callerHeaders).toEqual({ foo: 'bar' });
        });

        it('should keep custom headers with url, untyped request object and typed (Map) headers object', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, {
            // @ts-expect-error relies on implicit coercion
            headers: new Map().set('foo', 'bar'),
          });
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
        });

        it('should keep custom headers with url, untyped request object and tuple array headers', async () => {
          const url = getUrlForPath('/api/echo-headers.json');
          const response = await fetch(url, {
            headers: [
              ['foo', 'bar'],
              ['content-type', 'application/json'],
            ],
          });
          const span = await waitForSpan(url);
          const headers = await assertPropagationHeaders(response, span);

          expect(headers['foo']).toEqual('bar');
          expect(headers['content-type']).toEqual('application/json');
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
        await fetch(url).then((r) => r.json());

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
            const response = await fetch(url);

            await assertPropagationHeaders(response);
          });

          it('should not set trace propagation headers even with with `propagateTraceHeaderCorsUrls`', async () => {
            enableWithConfig({
              propagateTraceHeaderCorsUrls: [/example.com/],
            });
            const url = 'http://example.com/api/echo-headers.json';
            const response = await fetch(url);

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
            const response = await fetch(url);

            await assertPropagationHeaders(response);
          });

          it('should not call the propagator when propagation is skipped', async () => {
            const injectSpy = vi.spyOn(propagation, 'inject');
            const url = 'http://example.com/api/echo-headers.json';
            await fetch(url);

            expect(injectSpy).not.toHaveBeenCalled();
          });

          it('should not set trace propagation headers from an earlier same origin request that used the same init', async () => {
            const init: RequestInit = { headers: { foo: 'bar' } };
            await fetch(getUrlForPath('/api/echo-headers.json'), init).then(
              (r) => r.json(),
            );

            const url = 'http://example.com/api/echo-headers.json';
            const response = await fetch(url, init);
            const headers = await assertPropagationHeaders(response);

            expect(headers).toStrictEqual({ accept: '*/*', foo: 'bar' });
          });

          it('should not set trace propagation headers even with with `propagateTraceHeaderCorsUrls`', async () => {
            enableWithConfig({
              propagateTraceHeaderCorsUrls: [/example.com/],
            });
            const url = 'http://example.com/api/echo-headers.json';
            const response = await fetch(url);

            const span = await waitForSpan(url);
            await assertPropagationHeaders(response, span);
          });
        });
      });
    });

    describe('long-lived streaming requests', () => {
      it('should end the span when the stream completes', async () => {
        const url = getUrlForPath('/api/stream');
        const response = await fetch(url);

        expect(response.body instanceof ReadableStream).toBeTruthy();

        const reader = response.body?.getReader();
        expect(reader).toBeTruthy();

        if (reader) {
          const first = await reader.read();
          const text = new TextDecoder().decode(first.value);
          expect(first.done).toBeFalsy();
          expect(text).toMatch(/^data: \d+\n$/);
          reader.cancel('test-cancel');
        }

        // We increase here the timeout since the stream takes a bit more than 1sec.
        // The instrumentation tracks completion via an eagerly-consumed clone;
        // consumer-side cancellation does not propagate to the clone.
        const span = await waitForSpan(url, 1500);
        expect(span.ended).toBeTruthy();
      });
    });
  });
});
