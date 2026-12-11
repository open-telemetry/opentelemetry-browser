/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Logger } from '@opentelemetry/api';
import type {
  LogRecordProcessor,
  ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type {
  LCPMetricWithAttribution,
  MetricWithAttribution,
} from 'web-vitals/attribution';
import { defaultSanitizeUrl } from '#utils';
import {
  enableForTest,
  setupTestDiagLogger,
  setupTestLogExporter,
} from '#utils/test';
import { WebVitalsInstrumentation } from './instrumentation.ts';
import {
  ATTR_WEB_VITAL_DELTA,
  ATTR_WEB_VITAL_ID,
  ATTR_WEB_VITAL_INP_INPUT_DELAY,
  ATTR_WEB_VITAL_INP_INTERACTION_TARGET,
  ATTR_WEB_VITAL_INP_INTERACTION_TYPE,
  ATTR_WEB_VITAL_INP_LOAD_STATE,
  ATTR_WEB_VITAL_INP_NEXT_PAINT_TIME,
  ATTR_WEB_VITAL_INP_PRESENTATION_DELAY,
  ATTR_WEB_VITAL_INP_PROCESSING_DURATION,
  ATTR_WEB_VITAL_NAME,
  ATTR_WEB_VITAL_NAVIGATION_ID,
  ATTR_WEB_VITAL_NAVIGATION_TYPE,
  ATTR_WEB_VITAL_NAVIGATION_URL,
  ATTR_WEB_VITAL_RATING,
  ATTR_WEB_VITAL_VALUE,
  WEB_VITAL_EVENT_NAME,
} from './semconv.ts';

// Passes through to the real library, but can make one subscriber throw or
// report a fake metric instead.
const webVitalsMock = vi.hoisted(() => ({
  failing: undefined as string | undefined,
  calls: [] as string[],
  options: {} as Record<string, unknown>,
  metrics: {} as Record<string, unknown>,
}));

vi.mock('web-vitals/attribution', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('web-vitals/attribution')>();
  const track =
    <Args extends unknown[]>(
      name: string,
      subscribe: (...args: Args) => void,
    ) =>
    (...args: Args) => {
      webVitalsMock.calls.push(name);
      webVitalsMock.options[name] = args[1];
      if (webVitalsMock.failing === name) {
        throw new Error(`${name} subscribe failed`);
      }
      const metric = webVitalsMock.metrics[name];
      if (metric) {
        (args[0] as (metric: unknown) => void)(metric);
        return;
      }
      subscribe(...args);
    };
  return {
    ...actual,
    onCLS: track('CLS', actual.onCLS),
    onINP: track('INP', actual.onINP),
    onLCP: track('LCP', actual.onLCP),
    onFCP: track('FCP', actual.onFCP),
    onTTFB: track('TTFB', actual.onTTFB),
  };
});

describe('WebVitalsInstrumentation', () => {
  let inMemoryExporter: InMemoryLogRecordExporter;
  let instrumentation: WebVitalsInstrumentation;
  let testContainer: HTMLDivElement;

  beforeAll(() => {
    inMemoryExporter = setupTestLogExporter();
  });

  beforeEach(() => {
    testContainer = document.createElement('div');
    testContainer.id = 'test-container';
    document.body.appendChild(testContainer);
  });

  afterEach(() => {
    instrumentation?.disable();
    inMemoryExporter.reset();
    testContainer?.remove();
    vi.restoreAllMocks();
  });

  const getWebVitalLogs = () =>
    inMemoryExporter
      .getFinishedLogRecords()
      .filter((log) => log.eventName === WEB_VITAL_EVENT_NAME);

  const triggerVisibilityChange = () => {
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
  };

  const waitForMetric = async (
    metricName: string,
    timeoutMs = 1000,
  ): Promise<ReturnType<typeof getWebVitalLogs>[0]> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const logs = getWebVitalLogs();
      const found = logs.find(
        (log) => log.attributes[ATTR_WEB_VITAL_NAME] === metricName,
      );
      if (found) {
        return found;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Metric "${metricName}" not captured within ${timeoutMs}ms`,
    );
  };

  const createButton = (name: string, busyWaitMs = 16) => {
    const button = document.createElement('button');
    button.textContent = name;
    button.addEventListener('click', () => {
      const start = performance.now();
      while (performance.now() - start < busyWaitMs) {
        // busy wait
      }
    });
    testContainer.appendChild(button);
    return button;
  };

  const triggerINP = async (buttonName: string) => {
    await userEvent.click(page.getByRole('button', { name: buttonName }));
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    await new Promise((r) => setTimeout(r, 100));
    triggerVisibilityChange();
  };

  describe('restored navigation timestamps', () => {
    it.each(['FCP', 'LCP', 'TTFB'] as const)(
      'should add prerender activation to %s durations',
      (name) => {
        instrumentation = new WebVitalsInstrumentation();
        const metric = {
          name,
          value: 25,
          navigationStartTime: 0,
          attribution: { navigationEntry: { activationStart: 500 } },
        } as unknown as MetricWithAttribution;
        expect(instrumentation['_getTimestampForMetric'](metric)).toBe(525);
        metric.value = 0;
        expect(instrumentation['_getTimestampForMetric'](metric)).toBe(500);
        metric.navigationStartTime = 1000;
        expect(instrumentation['_getTimestampForMetric'](metric)).toBe(1000);
        metric.navigationStartTime = 0;
        Object.assign(metric.attribution, { navigationEntry: undefined });
        metric.value = 25;
        expect(instrumentation['_getTimestampForMetric'](metric)).toBe(25);
      },
    );
    it('should timestamp TTFB and paint metrics relative to bfcache restore', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);
      // Let initial navigation callbacks finish before simulating a restore.
      await new Promise((resolve) => setTimeout(resolve, 100));
      inMemoryExporter.reset();
      const restore = new PageTransitionEvent('pageshow', { persisted: true });
      window.dispatchEvent(restore);

      for (const name of ['ttfb', 'fcp', 'lcp']) {
        const log = await waitForMetric(name);
        const timestampMs = log.hrTime[0] * 1000 + log.hrTime[1] / 1e6;
        const expected =
          performance.timeOrigin +
          restore.timeStamp +
          Number(log.attributes[ATTR_WEB_VITAL_VALUE]);
        expect(timestampMs).toBeCloseTo(expected, 2);
        expect(log.attributes[ATTR_WEB_VITAL_NAVIGATION_TYPE]).toBe(
          'back-forward-cache',
        );
      }
    });
  });

  describe('INP metric', () => {
    it('should emit INP after user interaction', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);
      createButton('Click me');

      await triggerINP('Click me');

      const inpLog = await waitForMetric('inp');

      expect(inpLog.attributes[ATTR_WEB_VITAL_VALUE]).toBeGreaterThanOrEqual(0);
      expect(inpLog.attributes[ATTR_WEB_VITAL_DELTA]).toBeGreaterThanOrEqual(0);
      expect(inpLog.attributes[ATTR_WEB_VITAL_ID]).toBeDefined();
      expect(inpLog.attributes[ATTR_WEB_VITAL_NAVIGATION_TYPE]).toBeDefined();
      expect(['good', 'needs-improvement', 'poor']).toContain(
        inpLog.attributes[ATTR_WEB_VITAL_RATING],
      );
    });
  });

  describe('CLS metric', () => {
    it('should emit CLS after layout shift', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);

      const shifter = document.createElement('div');
      shifter.id = 'shifter';
      shifter.style.cssText =
        'width: 100px; height: 100px; background: red; position: relative;';
      testContainer.appendChild(shifter);

      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      await new Promise((r) => setTimeout(r, 100));

      const pusher = document.createElement('div');
      pusher.style.cssText = 'width: 100px; height: 200px; background: blue;';
      testContainer.insertBefore(pusher, shifter);

      await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      await new Promise((r) => setTimeout(r, 100));

      triggerVisibilityChange();

      const clsLog = await waitForMetric('cls');

      expect(typeof clsLog.attributes[ATTR_WEB_VITAL_VALUE]).toBe('number');
      expect(clsLog.attributes[ATTR_WEB_VITAL_VALUE]).toBeGreaterThanOrEqual(0);
      expect(clsLog.attributes[ATTR_WEB_VITAL_DELTA]).toBeGreaterThanOrEqual(0);
      expect(clsLog.attributes[ATTR_WEB_VITAL_ID]).toBeDefined();
      expect(['good', 'needs-improvement', 'poor']).toContain(
        clsLog.attributes[ATTR_WEB_VITAL_RATING],
      );
    });
  });

  describe('enable/disable', () => {
    it('should not emit metrics when disabled', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);
      instrumentation.disable();

      const button = document.createElement('button');
      button.textContent = 'Disabled test';
      testContainer.appendChild(button);

      await userEvent.click(
        page.getByRole('button', { name: 'Disabled test' }),
      );
      triggerVisibilityChange();
      await new Promise((r) => setTimeout(r, 200));

      const logs = getWebVitalLogs();
      expect(logs.length).toBe(0);
    });

    it('should resume emitting after re-enable, without duplicate listeners', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);
      instrumentation.disable();
      instrumentation.enable();
      instrumentation.disable();
      instrumentation.enable();

      createButton('Re-enabled test');
      await triggerINP('Re-enabled test');

      const inpLog = await waitForMetric('inp');
      expect(inpLog.attributes[ATTR_WEB_VITAL_NAME]).toBe('inp');
      // Listeners cannot be removed, so subscribing again on each enable would
      // report every metric more than once.
      await new Promise((r) => setTimeout(r, 200));
      const inpLogs = getWebVitalLogs().filter(
        (log) => log.attributes[ATTR_WEB_VITAL_NAME] === 'inp',
      );
      expect(inpLogs).toHaveLength(1);
    });

    it('should not emit when constructed but not enabled, until enable()', async () => {
      instrumentation = new WebVitalsInstrumentation();
      createButton('Not enabled');
      await triggerINP('Not enabled');
      await new Promise((r) => setTimeout(r, 200));
      expect(getWebVitalLogs()).toHaveLength(0);

      enableForTest(instrumentation);
      expect(instrumentation.isEnabled()).toBe(true);

      createButton('Enabled later');
      await triggerINP('Enabled later');
      await waitForMetric('inp');
    });

    it('enable, disable, enable does not subscribe twice', () => {
      webVitalsMock.calls.length = 0;
      instrumentation = new WebVitalsInstrumentation();

      enableForTest(instrumentation);
      instrumentation.disable();
      instrumentation.enable();

      expect(webVitalsMock.calls.filter((name) => name === 'CLS')).toHaveLength(
        1,
      );
    });
  });

  describe('attribution options', () => {
    it('should include attributes and body when both options are enabled', async () => {
      instrumentation = new WebVitalsInstrumentation({
        includeAttribution: true,
        includeRawAttribution: true,
      });
      enableForTest(instrumentation);

      createButton('Attribution test');
      await triggerINP('Attribution test');

      const inpLog = await waitForMetric('inp');
      expect(inpLog.body).toBeDefined();
      const parsed = JSON.parse(inpLog.body as string);
      expect(parsed).toHaveProperty('interactionTime');
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_INTERACTION_TARGET]).toBe(
        parsed.interactionTarget,
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_INTERACTION_TYPE]).toBe(
        'pointer',
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_INPUT_DELAY]).toBe(
        parsed.inputDelay,
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_PROCESSING_DURATION]).toBe(
        parsed.processingDuration,
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_PRESENTATION_DELAY]).toBe(
        parsed.presentationDelay,
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_NEXT_PAINT_TIME]).toBe(
        parsed.nextPaintTime,
      );
      expect(inpLog.attributes[ATTR_WEB_VITAL_INP_LOAD_STATE]).toBe(
        parsed.loadState,
      );
    });
  });

  describe('late enable', () => {
    it('TTFB is still reported when enable() is called after load', async () => {
      instrumentation = new WebVitalsInstrumentation();
      // TTFB is reported once. A subscription made while nothing is emitted
      // would receive it and drop it.
      await new Promise((r) => setTimeout(r, 200));

      enableForTest(instrumentation);

      const ttfbLog = await waitForMetric('ttfb');
      expect(ttfbLog.attributes[ATTR_WEB_VITAL_NAME]).toBe('ttfb');
    });
  });

  describe('emit failure', () => {
    it('should not let a failed emit reach the page as an uncaught error', async () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);
      // Stands in for a log processor that throws from onEmit.
      const emitSpy = vi
        .spyOn(
          (instrumentation as unknown as { logger: Logger }).logger,
          'emit',
        )
        .mockImplementation(() => {
          throw new Error('processor broke');
        });
      const pageErrors: unknown[] = [];
      const onPageError = (event: ErrorEvent) => {
        pageErrors.push(event.error);
        event.preventDefault();
      };
      window.addEventListener('error', onPageError);
      onTestFinished(() => window.removeEventListener('error', onPageError));

      createButton('Emit failure test');
      await triggerINP('Emit failure test');
      await vi.waitFor(() => expect(emitSpy).toHaveBeenCalled());

      expect(pageErrors).toEqual([]);
    });
  });

  describe('subscription failure', () => {
    it('should subscribe the other metrics and warn when one subscriber throws', () => {
      const { warn } = setupTestDiagLogger();
      webVitalsMock.failing = 'INP';
      webVitalsMock.calls.length = 0;
      onTestFinished(() => {
        webVitalsMock.failing = undefined;
      });

      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);

      expect(instrumentation.isEnabled()).toBe(true);
      expect(webVitalsMock.calls).toEqual(['CLS', 'INP', 'LCP', 'FCP', 'TTFB']);
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        'could not subscribe to INP',
        expect.any(Error),
      );

      instrumentation.disable();
      instrumentation.enable();

      expect(webVitalsMock.calls).toHaveLength(5);
    });
  });

  describe('applyCustomLogRecordData hook', () => {
    it('should catch and log errors from hook without crashing', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const errorHook = vi.fn(() => {
        throw new Error('Hook error');
      });

      instrumentation = new WebVitalsInstrumentation({
        applyCustomLogRecordData: errorHook,
      });
      enableForTest(instrumentation);

      createButton('Hook error test');
      await triggerINP('Hook error test');

      const inpLog = await waitForMetric('inp');
      expect(inpLog.attributes[ATTR_WEB_VITAL_NAME]).toBe('inp');
      expect(errorHook).toHaveBeenCalled();
    });

    it('should allow hook to add custom attributes', async () => {
      const customHook = vi.fn((logRecord) => {
        logRecord.attributes['custom.page'] = 'test-page';
      });

      instrumentation = new WebVitalsInstrumentation({
        applyCustomLogRecordData: customHook,
      });
      enableForTest(instrumentation);

      createButton('Custom attr test');
      await triggerINP('Custom attr test');

      const inpLog = await waitForMetric('inp');
      expect(inpLog.attributes['custom.page']).toBe('test-page');
      expect(customHook).toHaveBeenCalled();
    });

    it('should emit a one-time deprecation warning when the hook is used', async () => {
      const customHook = vi.fn((logRecord) => {
        logRecord.attributes['custom.page'] = 'test-page';
      });

      instrumentation = new WebVitalsInstrumentation({
        applyCustomLogRecordData: customHook,
      });
      const diagWarnSpy = vi
        .spyOn(
          (
            instrumentation as unknown as {
              _diag: { warn: (...a: unknown[]) => void };
            }
          )._diag,
          'warn',
        )
        .mockImplementation(() => {});

      enableForTest(instrumentation);

      createButton('Deprecation test 1');
      await triggerINP('Deprecation test 1');
      await waitForMetric('inp');

      createButton('Deprecation test 2');
      await triggerINP('Deprecation test 2');
      await waitForMetric('inp');

      expect(diagWarnSpy).toHaveBeenCalledTimes(1);
      expect(diagWarnSpy).toHaveBeenCalledWith(
        'applyCustomLogRecordData is deprecated. Use a custom LogRecordProcessor registered with LoggerProvider instead.',
      );
    });
  });

  describe('LogRecordProcessor custom attributes', () => {
    it('should allow custom LogRecordProcessor to add attributes in onEmit', async () => {
      const memoryExporter = new InMemoryLogRecordExporter();
      const customProcessor: LogRecordProcessor = {
        onEmit: (record: ReadWriteLogRecord) => {
          record.setAttribute('custom.processor.key', 'custom.processor.value');
        },
        shutdown: async () => {},
        forceFlush: async () => {},
      };
      const loggerProvider = new LoggerProvider({
        processors: [
          customProcessor,
          new SimpleLogRecordProcessor({ exporter: memoryExporter }),
        ],
      });

      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation, { loggerProvider });

      createButton('Processor test');
      await triggerINP('Processor test');

      await vi.waitFor(() => {
        const records = memoryExporter
          .getFinishedLogRecords()
          .filter((log) => log.eventName === WEB_VITAL_EVENT_NAME);
        expect(records.length).toBeGreaterThan(0);
        expect(records[0]?.attributes['custom.processor.key']).toBe(
          'custom.processor.value',
        );
      });
    });
  });

  describe('reportAllChanges', () => {
    const metrics = ['CLS', 'INP', 'LCP', 'FCP', 'TTFB'];

    beforeEach(() => {
      webVitalsMock.calls.length = 0;
      webVitalsMock.options = {};
    });

    const expectOptions = (reportAllChanges: boolean) => {
      for (const name of metrics) {
        expect(webVitalsMock.options[name]).toEqual({
          reportAllChanges,
          reportSoftNavs: false,
        });
      }
    };

    it('should pass reportAllChanges to every web-vitals listener', () => {
      instrumentation = new WebVitalsInstrumentation({
        reportAllChanges: true,
      });
      enableForTest(instrumentation);

      expectOptions(true);
    });

    it('should default reportAllChanges to false', () => {
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);

      expectOptions(false);
    });

    it('should preserve explicit false', () => {
      instrumentation = new WebVitalsInstrumentation({
        reportAllChanges: false,
      });
      enableForTest(instrumentation);

      expectOptions(false);
    });

    it('should subscribe once, on the first enable', () => {
      instrumentation = new WebVitalsInstrumentation({
        reportAllChanges: true,
      });
      expect(webVitalsMock.calls).toEqual([]);

      enableForTest(instrumentation);
      instrumentation.disable();
      instrumentation.enable();

      expect(webVitalsMock.calls).toEqual(metrics);
      expectOptions(true);
    });
  });

  describe('reportSoftNavs', () => {
    beforeEach(() => {
      webVitalsMock.options = {};
    });

    afterEach(() => {
      webVitalsMock.metrics = {};
    });

    const softNavLCP = {
      name: 'LCP',
      value: 500,
      delta: 500,
      rating: 'good',
      id: 'v5-soft',
      entries: [],
      navigationType: 'soft-navigation',
      navigationId: 7,
      navigationInteractionId: 3,
      navigationStartTime: 1000,
      navigationURL: 'https://example.com/next',
      attribution: {},
    } as unknown as LCPMetricWithAttribution;

    const toPerformanceMs = ([seconds, nanos]: [number, number]) =>
      seconds * 1e3 + nanos / 1e6 - performance.timeOrigin;

    it.each([
      { config: { reportSoftNavs: true }, expected: true },
      { config: { reportSoftNavs: false }, expected: false },
      { config: {}, expected: false },
    ])(
      'should register listeners with reportSoftNavs $expected for config $config',
      ({ config, expected }) => {
        instrumentation = new WebVitalsInstrumentation(config);
        enableForTest(instrumentation);

        for (const name of ['CLS', 'INP', 'LCP', 'FCP']) {
          expect(webVitalsMock.options[name]).toEqual({
            reportAllChanges: false,
            reportSoftNavs: expected,
          });
        }
      },
    );

    it('should not report soft navigations for TTFB', () => {
      instrumentation = new WebVitalsInstrumentation({ reportSoftNavs: true });
      enableForTest(instrumentation);

      expect(webVitalsMock.options['TTFB']).toEqual({
        reportAllChanges: false,
        reportSoftNavs: false,
      });
    });

    it('should add navigation id and url attributes', () => {
      webVitalsMock.metrics['LCP'] = softNavLCP;
      instrumentation = new WebVitalsInstrumentation({ reportSoftNavs: true });
      enableForTest(instrumentation);

      const [lcpLog] = getWebVitalLogs();
      expect(lcpLog?.attributes[ATTR_WEB_VITAL_NAVIGATION_TYPE]).toBe(
        'soft-navigation',
      );
      expect(lcpLog?.attributes[ATTR_WEB_VITAL_NAVIGATION_ID]).toBe(7);
      expect(lcpLog?.attributes[ATTR_WEB_VITAL_NAVIGATION_URL]).toBe(
        'https://example.com/next',
      );
    });

    it('should omit navigation attributes when web-vitals has none', () => {
      webVitalsMock.metrics['LCP'] = {
        ...softNavLCP,
        navigationId: 0,
        navigationURL: undefined,
      };
      instrumentation = new WebVitalsInstrumentation({ reportSoftNavs: true });
      enableForTest(instrumentation);

      const [lcpLog] = getWebVitalLogs();
      expect(lcpLog?.attributes).not.toHaveProperty(
        ATTR_WEB_VITAL_NAVIGATION_ID,
      );
      expect(lcpLog?.attributes).not.toHaveProperty(
        ATTR_WEB_VITAL_NAVIGATION_URL,
      );
    });

    it('should omit the navigation url when reportSoftNavs is off', () => {
      webVitalsMock.metrics['LCP'] = softNavLCP;
      instrumentation = new WebVitalsInstrumentation();
      enableForTest(instrumentation);

      const [lcpLog] = getWebVitalLogs();
      expect(lcpLog?.attributes[ATTR_WEB_VITAL_NAVIGATION_ID]).toBe(7);
      expect(lcpLog?.attributes).not.toHaveProperty(
        ATTR_WEB_VITAL_NAVIGATION_URL,
      );
    });

    it('should omit the navigation url when the browser does not support soft navigations', () => {
      vi.spyOn(
        PerformanceObserver,
        'supportedEntryTypes',
        'get',
      ).mockReturnValue(['largest-contentful-paint']);
      webVitalsMock.metrics['LCP'] = softNavLCP;
      instrumentation = new WebVitalsInstrumentation({ reportSoftNavs: true });
      enableForTest(instrumentation);

      const [lcpLog] = getWebVitalLogs();
      expect(lcpLog?.attributes).not.toHaveProperty(
        ATTR_WEB_VITAL_NAVIGATION_URL,
      );
    });

    it('should sanitize the navigation url', () => {
      webVitalsMock.metrics['LCP'] = {
        ...softNavLCP,
        navigationURL: 'https://example.com/next?token=secret',
      };
      instrumentation = new WebVitalsInstrumentation({
        reportSoftNavs: true,
        sanitizeUrl: defaultSanitizeUrl,
      });
      enableForTest(instrumentation);

      const [lcpLog] = getWebVitalLogs();
      expect(lcpLog?.attributes[ATTR_WEB_VITAL_NAVIGATION_URL]).toBe(
        'https://example.com/next?token=REDACTED',
      );
    });

    it.each([
      { navigationType: 'soft-navigation', navigationStartTime: 1000 },
      { navigationType: 'back-forward-cache', navigationStartTime: 2000 },
    ])(
      'should offset the timestamp by the navigation start for $navigationType',
      ({ navigationType, navigationStartTime }) => {
        webVitalsMock.metrics['LCP'] = {
          ...softNavLCP,
          navigationType,
          navigationStartTime,
        };
        instrumentation = new WebVitalsInstrumentation({
          reportSoftNavs: true,
        });
        enableForTest(instrumentation);

        const [lcpLog] = getWebVitalLogs();
        expect(lcpLog).toBeDefined();
        expect(toPerformanceMs(lcpLog?.hrTime ?? [0, 0])).toBeCloseTo(
          navigationStartTime + 500,
          0,
        );
      },
    );

    // Their attribution times are already absolute performance timestamps.
    it.each([
      { name: 'CLS', attribution: { largestShiftTime: 200 }, expected: 200 },
      { name: 'INP', attribution: { interactionTime: 300 }, expected: 300 },
    ])(
      'should not offset the $name timestamp',
      ({ name, attribution, expected }) => {
        webVitalsMock.metrics[name] = {
          ...softNavLCP,
          name,
          value: 50,
          attribution,
        };
        instrumentation = new WebVitalsInstrumentation({
          reportSoftNavs: true,
        });
        enableForTest(instrumentation);

        const log = getWebVitalLogs().find(
          (record) =>
            record.attributes[ATTR_WEB_VITAL_NAME] === name.toLowerCase(),
        );
        expect(log).toBeDefined();
        expect(toPerformanceMs(log?.hrTime ?? [0, 0])).toBeCloseTo(expected, 0);
      },
    );

    it('should time a placeholder INP at the navigation start', () => {
      webVitalsMock.metrics['INP'] = {
        ...softNavLCP,
        name: 'INP',
        value: 8,
        attribution: {},
      };
      instrumentation = new WebVitalsInstrumentation({ reportSoftNavs: true });
      enableForTest(instrumentation);

      const log = getWebVitalLogs().find(
        (record) => record.attributes[ATTR_WEB_VITAL_NAME] === 'inp',
      );
      expect(log).toBeDefined();
      expect(toPerformanceMs(log?.hrTime ?? [0, 0])).toBeCloseTo(1000, 0);
    });
  });
});
