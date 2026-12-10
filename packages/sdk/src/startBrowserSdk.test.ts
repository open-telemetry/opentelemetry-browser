/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ProxyTracerProvider } from '@opentelemetry/api';
import { context, diag, logs, propagation, trace } from '@opentelemetry/api';
import type { Instrumentation } from '@opentelemetry/browser-api';
import { defaultResource, detectResources } from '@opentelemetry/resources';
import {
  InMemoryLogRecordExporter,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import type { MockInstance } from 'vitest';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { TracesConfig, WebSdk } from './core/types.ts';
import { startLogsSdk } from './logs/startLogsSdk.ts';
import { quickStartBrowserSdk, startBrowserSdk } from './startBrowserSdk.ts';
import { startTracesSdk } from './traces/startTracesSdk.ts';

// Arrange
const SCHEDULE_DELAY = 10;

/**
 * Extracts the resource attributes from an OTLP/HTTP export request body
 * (either `resourceSpans` for traces or `resourceLogs` for logs) into a
 * simple key/value map so tests can assert on values like `service.name`.
 */
function resourceAttributesFromBody(
  body: BodyInit | null | undefined,
): Record<string, string> {
  const text =
    typeof body === 'string'
      ? body
      : new TextDecoder().decode(body as ArrayBuffer);
  const payload = JSON.parse(text);
  const resource =
    payload.resourceSpans?.[0]?.resource ?? payload.resourceLogs?.[0]?.resource;
  const attributes: Record<string, string> = {};
  for (const attr of resource?.attributes ?? []) {
    attributes[attr.key] = attr.value?.stringValue;
  }
  return attributes;
}

function createFakeInstrumentation(instrumentationName = 'fake') {
  return {
    instrumentationName,
    enable: vi.fn(),
    disable: vi.fn(),
    isEnabled: vi.fn(),
  } satisfies Instrumentation;
}

const LOGS_URL = 'http://localhost:4318/v1/logs';
const TRACES_URL = 'http://localhost:4318/v1/traces';
// There is no default export URL, so each signal sets its own
const SIGNAL_EXPORTS = {
  logs: { exportConfig: { url: LOGS_URL } },
  traces: { exportConfig: { url: TRACES_URL } },
};

describe('startBrowserSdk', () => {
  // `status` is required, or the OTLP exporter reports every export as failed
  const response = {
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  } as Response;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  const diagErrorSpy = vi.spyOn(diag, 'error');
  let browserSdk: WebSdk | undefined;

  // NOTE: we mock the registration of the logger/tracer provider because
  // the APIs only allow to register once. With the mock we can use
  // a dedicated provider for the test
  afterAll(() => {
    fetchSpy.mockRestore();
    diagErrorSpy.mockRestore();
  });
  afterEach(async () => {
    // `finally` so a failed shutdown still fails the test but does not leak
    // fetch calls or OTel globals into the next test.
    try {
      await browserSdk?.shutdown();
    } finally {
      browserSdk = undefined;
      fetchSpy.mockClear();
      diagErrorSpy.mockClear();
      logs.disable();
      trace.disable();
      context.disable();
      propagation.disable();
    }
  });

  it('should not start if an invalid URL is provided', async () => {
    // Act
    browserSdk = startBrowserSdk({
      // NOTE: we set a short delay to speed up tests and avoid test timeouts
      batchProcessorConfig: {
        scheduledDelayMillis: SCHEDULE_DELAY,
      },
      logs: { exportConfig: { url: 'this_is_not_an_URL' } },
      traces: { exportConfig: { url: TRACES_URL } },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toStrictEqual(true);
    expect(diagErrorSpy).toHaveBeenCalled();
    expect(diagErrorSpy.mock.lastCall?.[0]).toMatch(
      /Invalid OTLP export URL "this_is_not_an_URL". Logs SDK won't start/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('should not start for an invalid signal-specific URL even with custom processors', async () => {
    // Arrange: the traces signal provides its own processors and an invalid
    // export URL — the scenario the sandbox used to guard against by hand.
    let exportCalled = false;

    // Act
    browserSdk = startBrowserSdk({
      // NOTE: short delay so a logs signal that wrongly started would flush
      // within the wait below, which is what `fetchSpy` asserts against.
      batchProcessorConfig: {
        scheduledDelayMillis: SCHEDULE_DELAY,
      },
      traces: {
        processors: [
          new SimpleSpanProcessor({
            exporter: {
              export: () => (exportCalled = true),
              shutdown: () => Promise.resolve(),
            },
          }),
        ],
        exportConfig: { url: 'this_is_not_an_URL' },
      },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toStrictEqual(true);
    expect(diagErrorSpy).toHaveBeenCalled();
    expect(diagErrorSpy.mock.lastCall?.[0]).toMatch(
      /Invalid OTLP export URL "this_is_not_an_URL". Traces SDK won't start/,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(exportCalled).toStrictEqual(false);
  });

  it('should start where URL.parse is not available', async () => {
    // Arrange: Safari < 18 and Chrome/Firefox < 126 have no `URL.parse`
    const urlParse = Object.getOwnPropertyDescriptor(URL, 'parse');
    Reflect.deleteProperty(URL, 'parse');

    try {
      // Act
      browserSdk = startBrowserSdk({
        ...SIGNAL_EXPORTS,
        // NOTE: we set a short delay to speed up tests and avoid test timeouts
        batchProcessorConfig: {
          scheduledDelayMillis: SCHEDULE_DELAY,
        },
      });
      logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
      trace.getTracer('traces-sdk-test').startSpan('test').end();
      await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));
    } finally {
      if (urlParse) {
        Object.defineProperty(URL, 'parse', urlParse);
      }
    }

    // Assert
    expect(browserSdk.invalidConfig).toBeFalsy();
    expect(browserSdk.resource?.attributes).toEqual(
      defaultResource().attributes,
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy).not.toHaveBeenCalled();
  });

  it('should use the default configuration for batch processor', async () => {
    // Act
    browserSdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      // NOTE: we set a short delay to speed up tests and avoid test timeouts
      batchProcessorConfig: {
        scheduledDelayMillis: SCHEDULE_DELAY,
      },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toBeFalsy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy).not.toHaveBeenCalled();
    expect(
      fetchSpy.mock.calls.find((args) => args[0] === LOGS_URL),
    ).toBeDefined();
    expect(
      fetchSpy.mock.calls.find((args) => args[0] === TRACES_URL),
    ).toBeDefined();
  });

  it('sends the root headers with every signal, and a header the signal sets in any case wins', async () => {
    // Act
    browserSdk = startBrowserSdk({
      exportConfig: { headers: { authorization: 'root', 'x-root': 'root' } },
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
      logs: {
        exportConfig: { url: LOGS_URL, headers: { Authorization: 'logs' } },
      },
      traces: { exportConfig: { url: TRACES_URL } },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    const headersFor = (url: string) =>
      fetchSpy.mock.calls.find((args) => args[0] === url)?.[1]?.headers;
    expect(headersFor(LOGS_URL)).toMatchObject({
      Authorization: 'logs',
      'x-root': 'root',
    });
    expect(headersFor(LOGS_URL)).not.toHaveProperty('authorization');
    expect(headersFor(TRACES_URL)).toMatchObject({
      authorization: 'root',
      'x-root': 'root',
    });
  });

  it('sends the root headers with a signal that has processors and its own URL', async () => {
    // Act
    browserSdk = startBrowserSdk({
      exportConfig: { headers: { 'x-root': 'root' } },
      logs: {
        processors: [
          new SimpleLogRecordProcessor({
            exporter: new InMemoryLogRecordExporter(),
          }),
        ],
        exportConfig: { url: LOGS_URL },
      },
      traces: {
        processors: [
          new SimpleSpanProcessor({ exporter: new InMemorySpanExporter() }),
        ],
        exportConfig: { url: TRACES_URL },
      },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    // The root batch config is not pushed down with custom processors, so
    // flush through shutdown instead of waiting for the batch delay
    await browserSdk.shutdown();

    // Assert
    expect(fetchSpy.mock.calls.map((args) => args[0]).sort()).toEqual([
      LOGS_URL,
      TRACES_URL,
    ]);
    for (const args of fetchSpy.mock.calls) {
      expect(args[1]?.headers).toMatchObject({ 'x-root': 'root' });
    }
  });

  it('does not start without a signal, such as with a URL set at the root', async () => {
    // Act
    browserSdk = startBrowserSdk({
      // @ts-expect-error the root exportConfig has no `url`
      exportConfig: { url: 'http://otlp-signal-endpoint:4318' },
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toStrictEqual(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(diagErrorSpy.mock.calls.map((args) => args[0])).toEqual([
      expect.stringMatching(/No signal configured/),
    ]);
  });

  it('starts only the signals it is given', async () => {
    // Arrange
    const diagWarnSpy = vi.spyOn(diag, 'warn');

    try {
      // Act
      browserSdk = startBrowserSdk({
        batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
        traces: { exportConfig: { url: TRACES_URL } },
      });
      logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
      trace.getTracer('traces-sdk-test').startSpan('test').end();
      await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

      // Assert
      expect(browserSdk.invalidConfig).toBeUndefined();
      expect(fetchSpy.mock.calls.map((args) => args[0])).toEqual([TRACES_URL]);
      expect(diagErrorSpy).not.toHaveBeenCalled();
      expect(diagWarnSpy).not.toHaveBeenCalled();
    } finally {
      diagWarnSpy.mockRestore();
    }
  });

  it('does not start any signal when one has neither an export URL nor processors', async () => {
    // Arrange
    const setTracerProviderSpy = vi.spyOn(trace, 'setGlobalTracerProvider');

    try {
      // Act
      browserSdk = startBrowserSdk({
        batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
        logs: {},
        traces: { exportConfig: { url: TRACES_URL } },
      });
      trace.getTracer('traces-sdk-test').startSpan('test').end();
      await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

      // Assert
      expect(browserSdk.invalidConfig).toStrictEqual(true);
      expect(fetchSpy).not.toHaveBeenCalled();
      // Traces never started, so a corrected start can still set the globals
      expect(setTracerProviderSpy).not.toHaveBeenCalled();
      expect(diagErrorSpy.mock.calls.map((args) => args[0])).toEqual([
        expect.stringMatching(/No export URL or processors .* Logs SDK/),
      ]);
    } finally {
      setTracerProviderSpy.mockRestore();
    }
  });

  it('starts a signal without an export URL or processors when DEBUG adds the console exporter', () => {
    // Act
    browserSdk = startBrowserSdk({
      logLevel: 'DEBUG',
      logs: {},
      traces: { exportConfig: { url: TRACES_URL } },
    });

    // Assert
    expect(browserSdk.invalidConfig).toBeUndefined();
    expect(diagErrorSpy).not.toHaveBeenCalled();
  });

  it('does not start any signal for an empty signal URL', async () => {
    // Act: an empty value is usually an unset variable
    browserSdk = startBrowserSdk({
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
      logs: { exportConfig: { url: '' } },
      traces: { exportConfig: { url: TRACES_URL } },
    });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toStrictEqual(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not modify the config objects it is given', () => {
    // Arrange
    const config = {
      exportConfig: { headers: { 'x-root': 'root' } },
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
      logs: { exportConfig: { url: LOGS_URL, headers: { 'x-logs': 'logs' } } },
      traces: { exportConfig: { url: TRACES_URL } },
    };
    const snapshot = structuredClone(config);

    // Act
    browserSdk = startBrowserSdk(config);

    // Assert
    expect(config).toStrictEqual(snapshot);
  });

  it('should accept exporter confgiration with URL and headers', async () => {
    // Act
    browserSdk = startBrowserSdk({
      batchProcessorConfig: {
        // NOTE: we set a short delay to speed up tests and avoid test timeouts
        scheduledDelayMillis: SCHEDULE_DELAY,
      },
      exportConfig: { headers: { bar: 'baz' } },
      ...SIGNAL_EXPORTS,
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy).not.toHaveBeenCalled();
    fetchSpy.mock.calls.forEach((args) => {
      expect(args[1]).containSubset({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          bar: 'baz',
        },
      });
    });
  });

  it("enables instrumentations with the SDK's providers and propagator", () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      instrumentations: [instrumentation],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });

    // Assert
    expect(instrumentation.enable).toHaveBeenCalledOnce();
    const deps = instrumentation.enable.mock.lastCall?.[0];
    expect(deps).toStrictEqual({
      tracerProvider: expect.anything(),
      loggerProvider: expect.anything(),
      propagator: expect.anything(),
      exportUrls: [
        'http://localhost:4318/v1/logs',
        'http://localhost:4318/v1/traces',
      ],
    });
    expect(
      (trace.getTracerProvider() as ProxyTracerProvider).getDelegate(),
    ).toBe(deps.tracerProvider);
  });

  it('passes the export URLs as the browser serializes them', () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = startBrowserSdk({
      instrumentations: [instrumentation],
      logs: { exportConfig: { url: 'http://COLLECTOR.EXAMPLE:80/v1/logs' } },
      traces: {
        exportConfig: { url: 'https://collector.example:443/v1/traces' },
      },
    });

    // Assert
    expect(instrumentation.enable.mock.lastCall?.[0]?.exportUrls).toEqual([
      'http://collector.example/v1/logs',
      'https://collector.example/v1/traces',
    ]);
  });

  it('drops the fragment of an export URL', async () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = startBrowserSdk({
      instrumentations: [instrumentation],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
      logs: { exportConfig: { url: `${LOGS_URL}#fragment` } },
      traces: { exportConfig: { url: TRACES_URL } },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(fetchSpy.mock.calls.map((args) => args[0])).toEqual([LOGS_URL]);
    expect(instrumentation.enable.mock.lastCall?.[0]?.exportUrls).toEqual([
      LOGS_URL,
      TRACES_URL,
    ]);
  });

  it('passes no export URL for a signal with custom processors and no exportConfig', () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();
    const exporter = new InMemoryLogRecordExporter();

    // Act
    browserSdk = startBrowserSdk({
      instrumentations: [instrumentation],
      logs: {
        processors: [new SimpleLogRecordProcessor({ exporter })],
      },
      traces: { exportConfig: { url: TRACES_URL } },
    });

    // Assert
    expect(instrumentation.enable.mock.lastCall?.[0]?.exportUrls).toEqual([
      TRACES_URL,
    ]);
  });

  it('enabled: false builds the SDK but does not enable instrumentations, and sdk.enable() does', async () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = startBrowserSdk({
      enabled: false,
      ...SIGNAL_EXPORTS,
      instrumentations: [instrumentation],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });
    // Consent covers instrumentations only, so manual telemetry still exports
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await new Promise((r) => setTimeout(r, SCHEDULE_DELAY + 5));

    // Assert
    expect(browserSdk.invalidConfig).toBeFalsy();
    expect(instrumentation.enable).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Act
    browserSdk.enable();

    // Assert
    expect(instrumentation.enable).toHaveBeenCalledOnce();
    expect(instrumentation.enable.mock.lastCall?.[0]).toMatchObject({
      tracerProvider: expect.anything(),
      loggerProvider: expect.anything(),
      propagator: expect.anything(),
    });
  });

  it('sdk.disable() then sdk.enable() passes the same deps object both times', () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();
    browserSdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      instrumentations: [instrumentation],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });

    // Act
    browserSdk.disable();
    browserSdk.enable();

    // Assert
    expect(instrumentation.disable).toHaveBeenCalledOnce();
    expect(instrumentation.enable).toHaveBeenCalledTimes(2);
    const [first, second] = instrumentation.enable.mock.calls;
    expect(second?.[0]).toBe(first?.[0]);
  });

  it('shutdown disables instrumentations, then enable() does nothing', async () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();
    const sdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      instrumentations: [instrumentation],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });

    // Act
    await sdk.shutdown();
    sdk.enable();
    sdk.disable();

    // Assert
    expect(instrumentation.enable).toHaveBeenCalledOnce();
    expect(instrumentation.disable).toHaveBeenCalledOnce();
  });

  it('one instrumentation that throws from enable or disable does not stop the others; the error is logged', async () => {
    // Arrange
    const failing = createFakeInstrumentation('failing');
    failing.enable.mockImplementation(() => {
      throw new Error('enable failed');
    });
    failing.disable.mockImplementation(() => {
      throw new Error('disable failed');
    });
    const healthy = createFakeInstrumentation('healthy');
    diagErrorSpy.mockClear();

    // Act
    const sdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      instrumentations: [failing, healthy],
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });

    // Assert
    expect(healthy.enable).toHaveBeenCalledOnce();
    expect(diagErrorSpy).toHaveBeenCalledOnce();
    expect(diagErrorSpy.mock.lastCall?.[0]).toMatch(/failing/);

    // Act
    sdk.disable();

    // Assert
    expect(healthy.disable).toHaveBeenCalledOnce();
    expect(diagErrorSpy).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy.mock.lastCall?.[0]).toMatch(/failing/);

    // Act
    sdk.enable();
    await sdk.shutdown();

    // Assert: shutdown also continues past the failing instance
    expect(healthy.enable).toHaveBeenCalledTimes(2);
    expect(healthy.disable).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy).toHaveBeenCalledTimes(4);
  });

  it('a null entry or a class passed instead of an instance is skipped with one error naming its index; the others still run', async () => {
    // Arrange
    class ForgotNew {
      instrumentationName = 'forgot-new';
      enable() {}
      disable() {}
      isEnabled() {
        return false;
      }
    }
    const healthy = createFakeInstrumentation('healthy');
    const instrumentations = [
      null,
      ForgotNew,
      healthy,
    ] as unknown as Instrumentation[];
    diagErrorSpy.mockClear();

    // Act
    browserSdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      instrumentations,
      batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
    });

    // Assert
    expect(healthy.enable).toHaveBeenCalledOnce();
    expect(diagErrorSpy).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy.mock.calls[0]?.[0]).toMatch(/instrumentations\[0\]/);
    expect(diagErrorSpy.mock.calls[1]?.[0]).toMatch(/instrumentations\[1\]/);

    // Act
    browserSdk.disable();
    browserSdk.enable();
    await browserSdk.shutdown();

    // Assert: skipped entries are not logged again
    expect(healthy.enable).toHaveBeenCalledTimes(2);
    expect(healthy.disable).toHaveBeenCalledTimes(2);
    expect(diagErrorSpy).toHaveBeenCalledTimes(2);
  });

  it('setGlobals: false does not set the global tracer provider, logger provider, propagator or context manager', () => {
    // Arrange
    const earlierTracerProvider = new TracerProvider();
    trace.setGlobalTracerProvider(earlierTracerProvider);
    const setLoggerProviderSpy = vi.spyOn(logs, 'setGlobalLoggerProvider');
    const setPropagatorSpy = vi.spyOn(propagation, 'setGlobalPropagator');
    const setContextManagerSpy = vi.spyOn(context, 'setGlobalContextManager');
    const instrumentation = createFakeInstrumentation();

    try {
      // Act
      browserSdk = startBrowserSdk({
        ...SIGNAL_EXPORTS,
        setGlobals: false,
        instrumentations: [instrumentation],
        batchProcessorConfig: { scheduledDelayMillis: SCHEDULE_DELAY },
      });

      // Assert
      expect(
        (trace.getTracerProvider() as ProxyTracerProvider).getDelegate(),
      ).toBe(earlierTracerProvider);
      expect(setLoggerProviderSpy).not.toHaveBeenCalled();
      expect(setPropagatorSpy).not.toHaveBeenCalled();
      expect(setContextManagerSpy).not.toHaveBeenCalled();
      // The instances still get the SDK's own providers through deps
      const deps = instrumentation.enable.mock.lastCall?.[0];
      expect(deps?.tracerProvider).toBeDefined();
      expect(deps?.tracerProvider).not.toBe(earlierTracerProvider);
      expect(deps?.loggerProvider).toBeDefined();
      expect(deps?.propagator).toBeDefined();
    } finally {
      setLoggerProviderSpy.mockRestore();
      setPropagatorSpy.mockRestore();
      setContextManagerSpy.mockRestore();
    }
  });

  it('should not enable instrumentations when an invalid URL is provided', async () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = startBrowserSdk({
      logs: { exportConfig: { url: 'this_is_not_an_URL' } },
      instrumentations: [instrumentation],
    });
    await browserSdk.shutdown();

    // Assert
    expect(instrumentation.enable).not.toHaveBeenCalled();
    expect(instrumentation.disable).not.toHaveBeenCalled();
  });

  it('runs detectors once and shares the resource with logs and traces', async () => {
    // Arrange
    const detector = {
      detect: vi.fn(() => ({
        attributes: { 'browser.language': 'en-US', 'browser.mobile': false },
      })),
    };
    const logExporter = new InMemoryLogRecordExporter();
    const spanExporter = new InMemorySpanExporter();
    const logProcessor = new SimpleLogRecordProcessor({
      exporter: logExporter,
    });
    const spanProcessor = new SimpleSpanProcessor({ exporter: spanExporter });

    // Act
    browserSdk = startBrowserSdk({
      resourceDetectors: [detector],
      logs: { processors: [logProcessor] },
      traces: { processors: [spanProcessor] },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await Promise.all([logProcessor.forceFlush(), spanProcessor.forceFlush()]);

    // Assert
    expect(detector.detect).toHaveBeenCalledOnce();
    expect(logExporter.getFinishedLogRecords()).toHaveLength(1);
    expect(spanExporter.getFinishedSpans()).toHaveLength(1);
    expect(logExporter.getFinishedLogRecords()[0]?.resource).toBe(
      browserSdk.resource,
    );
    expect(spanExporter.getFinishedSpans()[0]?.resource).toBe(
      browserSdk.resource,
    );
    expect(browserSdk.resource?.attributes).toMatchObject({
      'browser.language': 'en-US',
      'browser.mobile': false,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(diagErrorSpy).not.toHaveBeenCalled();
  });

  it('exports immediate logs and spans after pending resource attributes resolve', async () => {
    // Arrange
    let resolveDetected: ((value: string) => void) | undefined;
    const detected = new Promise<string>((resolve) => {
      resolveDetected = resolve;
    });
    const detector = {
      detect: vi.fn(() => ({
        attributes: {
          'browser.platform': detected,
          'service.name': detected,
          'service.version': detected,
        },
      })),
    };

    // Act
    browserSdk = startBrowserSdk({
      ...SIGNAL_EXPORTS,
      resourceDetectors: [detector],
      resourceAttributes: { 'service.name': 'my-service' },
      serviceVersion: '1.0.0',
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();

    try {
      // Assert
      expect(browserSdk.resource?.asyncAttributesPending).toBe(true);

      // Act
      const shutdown = browserSdk.shutdown();
      await Promise.resolve();

      // Assert
      expect(fetchSpy).not.toHaveBeenCalled();

      // Act
      resolveDetected?.('detected-value');
      await shutdown;
    } finally {
      resolveDetected?.('detected-value');
    }

    // Assert
    expect(detector.detect).toHaveBeenCalledOnce();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    for (const args of fetchSpy.mock.calls) {
      expect(resourceAttributesFromBody(args[1]?.body)).toMatchObject({
        'browser.platform': 'detected-value',
        'service.name': 'my-service',
        'service.version': '1.0.0',
      });
    }
    expect(diagErrorSpy).not.toHaveBeenCalled();
  });

  it('shares a pre-built resource between standalone logs and traces', async () => {
    // Arrange
    const detector = {
      detect: vi.fn(() => ({ attributes: { 'browser.language': 'en-US' } })),
    };
    const resource = defaultResource().merge(
      detectResources({ detectors: [detector] }),
    );
    const logExporter = new InMemoryLogRecordExporter();
    const spanExporter = new InMemorySpanExporter();
    const logProcessor = new SimpleLogRecordProcessor({
      exporter: logExporter,
    });
    const spanProcessor = new SimpleSpanProcessor({ exporter: spanExporter });
    const logsSdk = startLogsSdk({
      resource,
      setGlobals: false,
      processors: [logProcessor],
    });
    const tracesSdk = startTracesSdk({
      resource,
      setGlobals: false,
      processors: [spanProcessor],
    });
    // @ts-expect-error a pre-built resource cannot be combined with serviceName
    const invalidConfig: TracesConfig = {
      resource,
      serviceName: 'my-app',
    };
    expect(invalidConfig.resource).toBe(resource);

    try {
      // Act
      logsSdk.loggerProvider
        ?.getLogger('logs-sdk-test')
        .emit({ eventName: 'test' });
      tracesSdk.tracerProvider
        ?.getTracer('traces-sdk-test')
        .startSpan('test')
        .end();
      await Promise.all([
        logProcessor.forceFlush(),
        spanProcessor.forceFlush(),
      ]);

      // Assert
      expect(detector.detect).toHaveBeenCalledOnce();
      expect(logsSdk.resource).toBe(resource);
      expect(tracesSdk.resource).toBe(resource);
      expect(logExporter.getFinishedLogRecords()).toHaveLength(1);
      expect(spanExporter.getFinishedSpans()).toHaveLength(1);
      expect(logExporter.getFinishedLogRecords()[0]?.resource).toBe(resource);
      expect(spanExporter.getFinishedSpans()[0]?.resource).toBe(resource);
      expect(diagErrorSpy).not.toHaveBeenCalled();
    } finally {
      await Promise.all([logsSdk.shutdown(), tracesSdk.shutdown()]);
    }
  });

  it('does not run resource detectors when configuration is invalid', () => {
    const detector = { detect: vi.fn() };

    browserSdk = startBrowserSdk({
      resourceDetectors: [detector],
      traces: { exportConfig: { url: 'this_is_not_an_URL' } },
    });

    expect(browserSdk.invalidConfig).toBe(true);
    expect(browserSdk.resource).toBeUndefined();
    expect(detector.detect).not.toHaveBeenCalled();
  });
});

describe('quickStartBrowserSdk', () => {
  // NOTE: `status` is required so the OTLP exporter treats the response as a
  // success; these tests flush via `shutdown()` and would otherwise surface
  // the export failure.
  const response = {
    ok: true,
    status: 200,
    json: async () => ({ ok: true }),
  } as Response;
  // NOTE: the spies are installed per-test so this suite does not depend on
  // the `startBrowserSdk` suite above, which shares the same `globalThis.fetch`
  // spy and restores it in its `afterAll`.
  let fetchSpy: MockInstance;
  let consoleDirSpy: MockInstance;
  let diagErrorSpy: MockInstance;
  let browserSdk: WebSdk | undefined;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    consoleDirSpy = vi.spyOn(console, 'dir').mockImplementation(() => {});
    diagErrorSpy = vi.spyOn(diag, 'error');
  });
  afterEach(async () => {
    // Most tests already shut the SDK down. A second `shutdown()` returns the
    // first result, not an "already shut down" error, so do not swallow it.
    try {
      await browserSdk?.shutdown();
    } finally {
      browserSdk = undefined;
      // Unlike `mockRestore()`, this does not throw if `beforeEach` failed
      // before creating every spy
      vi.restoreAllMocks();
      logs.disable();
      trace.disable();
      context.disable();
      propagation.disable();
    }
  });

  it('should forward the export URL and headers to the exporters', async () => {
    // Act
    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      exportHeaders: { bar: 'baz' },
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    // NOTE: quick start uses batch processors with default (long) delays,
    // so we flush via shutdown instead of waiting for the scheduled export
    await browserSdk.shutdown();

    // Assert
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(
      fetchSpy.mock.calls.find(
        (args) => args[0] === 'http://otlp-signal-endpoint:4318/v1/logs',
      ),
    ).toBeDefined();
    expect(
      fetchSpy.mock.calls.find(
        (args) => args[0] === 'http://otlp-signal-endpoint:4318/v1/traces',
      ),
    ).toBeDefined();
    fetchSpy.mock.calls.forEach((args) => {
      expect(args[1]).containSubset({
        method: 'POST',
        headers: { bar: 'baz' },
      });
    });
    // Console output belongs to DEBUG and above. Without this, making the
    // console processors unconditional would leave every test green.
    expect(consoleDirSpy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'http://localhost:8080/otlp-http',
      'http://localhost:8080/otlp-http/v1/logs',
      'http://localhost:8080/otlp-http/v1/traces',
    ],
    [
      'http://localhost:8080/otlp-http/',
      'http://localhost:8080/otlp-http/v1/logs',
      'http://localhost:8080/otlp-http/v1/traces',
    ],
    [
      'https://collector.example/otlp?tenant=a',
      'https://collector.example/otlp/v1/logs?tenant=a',
      'https://collector.example/otlp/v1/traces?tenant=a',
    ],
  ])(
    'appends the signal paths to the path of %s',
    async (exportBaseUrl, logsUrl, tracesUrl) => {
      // Act
      browserSdk = quickStartBrowserSdk({ exportBaseUrl });
      logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
      trace.getTracer('traces-sdk-test').startSpan('test').end();
      await browserSdk.shutdown();

      // Assert
      expect(fetchSpy.mock.calls.map((args) => args[0]).sort()).toEqual([
        logsUrl,
        tracesUrl,
      ]);
    },
  );

  it('does not start with the replaced exportUrl option', () => {
    // Act
    browserSdk = quickStartBrowserSdk({
      // @ts-expect-error `exportUrl` is replaced by `exportBaseUrl`
      exportUrl: 'http://otlp-signal-endpoint:4318',
    });

    // Assert
    expect(browserSdk.invalidConfig).toBe(true);
  });

  it('should propagate service name and version as resource attributes', async () => {
    // Act
    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      serviceName: 'my-service',
      serviceVersion: '1.2.3',
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await browserSdk.shutdown();

    // Assert: both the logs and traces payloads carry the resource attributes
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    fetchSpy.mock.calls.forEach((args) => {
      const attributes = resourceAttributesFromBody(args[1]?.body);
      expect(attributes['service.name']).toBe('my-service');
      expect(attributes['service.version']).toBe('1.2.3');
    });
  });

  it('passes resource detectors to the root SDK', () => {
    const detector = {
      detect: vi.fn(() => ({ attributes: { 'browser.language': 'en-US' } })),
    };

    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      resourceDetectors: [detector],
    });

    expect(detector.detect).toHaveBeenCalledOnce();
    expect(browserSdk.resource?.attributes['browser.language']).toBe('en-US');
  });

  it('should add console processors and export via OTLP when logLevel is DEBUG', async () => {
    // Act
    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      exportHeaders: { 'x-test-header': 'test-value' },
      logLevel: 'DEBUG',
    });
    // Console exporters use SimpleProcessors, which export synchronously
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await browserSdk.shutdown();

    // Assert: the console exporters write to `console.dir`
    expect(consoleDirSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const logsCall = fetchSpy.mock.calls.find(
      (args) => args[0] === 'http://otlp-signal-endpoint:4318/v1/logs',
    );
    expect(logsCall).toBeDefined();
    expect(logsCall?.[1]).containSubset({
      method: 'POST',
      headers: {
        'x-test-header': 'test-value',
      },
    });

    const tracesCall = fetchSpy.mock.calls.find(
      (args) => args[0] === 'http://otlp-signal-endpoint:4318/v1/traces',
    );
    expect(tracesCall).toBeDefined();
    expect(tracesCall?.[1]).containSubset({
      method: 'POST',
      headers: {
        'x-test-header': 'test-value',
      },
    });
  });

  it('should add console processors for log levels above DEBUG', async () => {
    // Act: `VERBOSE` is louder than `DEBUG`, so it must not print less
    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      logLevel: 'VERBOSE',
    });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    trace.getTracer('traces-sdk-test').startSpan('test').end();
    await browserSdk.shutdown();

    // Assert
    expect(consoleDirSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('should not fall back to the default endpoint for an empty export URL', async () => {
    // Act: `exportBaseUrl` is required, so an empty value is an unset variable
    browserSdk = quickStartBrowserSdk({ exportBaseUrl: '' });
    logs.getLogger('logs-sdk-test').emit({ eventName: 'test' });
    await browserSdk.shutdown();

    // Assert
    expect(browserSdk.invalidConfig).toStrictEqual(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('quickStartBrowserSdk forwards enabled and instrumentations', () => {
    // Arrange
    const instrumentation = createFakeInstrumentation();

    // Act
    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'http://otlp-signal-endpoint:4318',
      enabled: false,
      instrumentations: [instrumentation],
    });

    // Assert
    expect(instrumentation.enable).not.toHaveBeenCalled();

    // Act
    browserSdk.enable();

    // Assert
    expect(instrumentation.enable).toHaveBeenCalledOnce();
  });

  it('should emit only one error for an invalid URL in DEBUG mode', async () => {
    diagErrorSpy.mockClear();

    browserSdk = quickStartBrowserSdk({
      exportBaseUrl: 'not_a_valid_url',
      logLevel: 'DEBUG',
    });

    expect(browserSdk.invalidConfig).toBe(true);
    expect(diagErrorSpy).toHaveBeenCalledTimes(1);
    expect(diagErrorSpy.mock.calls[0]?.[0]).toMatch(
      /Invalid OTLP export URL "not_a_valid_url"/,
    );
  });
});
