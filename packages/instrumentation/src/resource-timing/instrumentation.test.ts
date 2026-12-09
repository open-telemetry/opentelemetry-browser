/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Span } from '@opentelemetry/api';
import { hrTime } from '@opentelemetry/core';
import type { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { getNetworkContextRegistry } from '#utils';
import {
  enableForTest,
  setupTestDiagLogger,
  setupTestLogExporter,
} from '#utils/test';
import {
  clearDocumentLoadContext,
  setDocumentLoadContext,
} from '../document-load/context.ts';
import * as shimModule from './idle-callback-shim.ts';
import { ResourceTimingInstrumentation } from './instrumentation.ts';
import {
  ATTR_RESOURCE_DURATION,
  ATTR_RESOURCE_FETCH_START,
  ATTR_RESOURCE_RESPONSE_END,
  ATTR_RESOURCE_TRANSFER_SIZE,
  ATTR_RESOURCE_URL,
  RESOURCE_TIMING_EVENT_NAME,
} from './semconv.ts';

// supportsIdleCallback is a module-level constant (false in jsdom). The shim
// always uses the setTimeout fallback in tests. We spy on requestIdleCallbackShim
// to capture the scheduled callback and invoke it with a controlled deadline.
function triggerIdleCallback(timeRemaining = 10, didTimeout = false): void {
  const callback = vi.mocked(shimModule.requestIdleCallbackShim).mock
    .lastCall?.[0];
  callback?.({ timeRemaining: () => timeRemaining, didTimeout });
}

describe('ResourceTimingInstrumentation', () => {
  let instrumentation: ResourceTimingInstrumentation;
  let inMemoryExporter: InMemoryLogRecordExporter;
  let mockObserver: {
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  };
  let observerCallback: PerformanceObserverCallback;
  let PerformanceObserverMock: ReturnType<typeof vi.fn>;
  let mockDocument: {
    readyState: string;
    hidden: boolean;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };

  beforeAll(() => {
    inMemoryExporter = setupTestLogExporter();
  });

  beforeEach(() => {
    vi.spyOn(shimModule, 'requestIdleCallbackShim');
    vi.spyOn(shimModule, 'cancelIdleCallbackShim');

    mockObserver = {
      observe: vi.fn(),
      disconnect: vi.fn(),
    };

    PerformanceObserverMock = Object.assign(
      vi.fn(function (this: unknown, callback: PerformanceObserverCallback) {
        observerCallback = callback;
        return mockObserver;
      }),
      { supportedEntryTypes: ['resource'] },
    );

    mockDocument = {
      readyState: 'complete',
      hidden: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };

    vi.stubGlobal('document', mockDocument);

    vi.stubGlobal('window', {
      PerformanceObserver: PerformanceObserverMock,
      setTimeout: vi.fn(() => 1),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
    });

    vi.stubGlobal('PerformanceObserver', PerformanceObserverMock);
  });

  afterEach(() => {
    instrumentation?.disable();
    clearDocumentLoadContext();
    inMemoryExporter.reset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['idle callback', 'visibilitychange', 'disable'])(
    'should preserve the resource start time when flushed by %s',
    (flush) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const visibilityListeners: Array<() => void> = [];
      mockDocument.addEventListener = vi.fn((event, handler) => {
        if (event === 'visibilitychange') {
          visibilityListeners.push(handler as () => void);
        }
      });
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      observerCallback(
        createMockPerformanceObserverEntryList([
          createMockResourceEntry({ startTime: 0 }),
          createMockResourceEntry({ startTime: 42.5 }),
        ]),
        mockObserver as unknown as PerformanceObserver,
      );
      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(0);
      vi.setSystemTime(performance.timeOrigin + 5000);

      if (flush === 'idle callback') {
        triggerIdleCallback();
      } else if (flush === 'visibilitychange') {
        mockDocument.hidden = true;
        for (const handler of visibilityListeners) {
          handler();
        }
      } else {
        instrumentation.disable();
      }

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records.map((record) => record.hrTime)).toEqual([
        hrTime(0),
        hrTime(42.5),
      ]);
    },
  );

  describe('Instrumentation lifecycle', () => {
    it('should not observe until enabled, and disconnect on disable', () => {
      instrumentation = new ResourceTimingInstrumentation();
      expect(PerformanceObserverMock).not.toHaveBeenCalled();

      enableForTest(instrumentation);
      expect(PerformanceObserverMock).toHaveBeenCalledTimes(1);

      instrumentation.disable();
      expect(mockObserver.disconnect).toHaveBeenCalledTimes(1);
    });

    it('should replay buffered entries only on the first enable()', () => {
      instrumentation = new ResourceTimingInstrumentation();

      enableForTest(instrumentation);
      instrumentation.disable();
      instrumentation.enable();

      // A buffered observe on a later enable() would emit every earlier entry again.
      expect(
        mockObserver.observe.mock.calls.map(
          ([options]) => (options as PerformanceObserverInit).buffered,
        ),
      ).toEqual([true, false]);
    });

    it('should wait for load event when document not ready', () => {
      const listeners = new Map();
      vi.stubGlobal('document', {
        readyState: 'loading',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('window', {
        PerformanceObserver: PerformanceObserverMock,
        addEventListener: vi.fn((event, handler, options) => {
          listeners.set(event, { handler, options });
        }),
        removeEventListener: vi.fn(),
        setTimeout: vi.fn(() => 1),
        clearTimeout: vi.fn(),
      });

      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      expect(PerformanceObserverMock).not.toHaveBeenCalled();

      const loadListener = listeners.get('load');
      expect(loadListener?.options?.once).toBe(true);
      loadListener?.handler();

      expect(PerformanceObserverMock).toHaveBeenCalled();
    });

    it('should remove load listener when disabled before load fires', () => {
      const removeEventListener = vi.fn();
      vi.stubGlobal('document', {
        readyState: 'loading',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('window', {
        PerformanceObserver: PerformanceObserverMock,
        addEventListener: vi.fn(),
        removeEventListener,
        setTimeout: vi.fn(() => 1),
        clearTimeout: vi.fn(),
      });

      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);
      instrumentation.disable();

      expect(removeEventListener).toHaveBeenCalledWith(
        'load',
        expect.any(Function),
      );
      expect(PerformanceObserverMock).not.toHaveBeenCalled();
    });

    it('should flush pending entries on disable', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const mockEntries = [
        createMockResourceEntry({ name: 'https://example.com/entry1.js' }),
        createMockResourceEntry({ name: 'https://example.com/entry2.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(mockEntries),
        mockObserver as unknown as PerformanceObserver,
      );

      instrumentation.disable();

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/entry1.js',
      );
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/entry2.js',
      );
    });

    it('should roll back when observe() throws, and retry on the next enable()', () => {
      const { error } = setupTestDiagLogger();
      mockObserver.observe.mockImplementationOnce(() => {
        throw new TypeError('observe failed');
      });

      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      expect(instrumentation.isEnabled()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringMatching(/enable failed/),
        expect.any(TypeError),
      );

      instrumentation.enable();

      expect(instrumentation.isEnabled()).toBe(true);
      // The failed attempt did not replay the buffer, so the retry still must.
      expect(mockObserver.observe).toHaveBeenLastCalledWith({
        type: 'resource',
        buffered: true,
      });
    });

    it('should turn off, as if enable() failed, when observe() fails from the load event', () => {
      const { error } = setupTestDiagLogger();
      const listeners = new Map();
      const documentRemoveEventListener = vi.fn();
      vi.stubGlobal('document', {
        readyState: 'loading',
        addEventListener: vi.fn(),
        removeEventListener: documentRemoveEventListener,
      });
      vi.stubGlobal('window', {
        PerformanceObserver: PerformanceObserverMock,
        addEventListener: vi.fn((event, handler) => {
          listeners.set(event, handler);
        }),
        removeEventListener: vi.fn(),
        setTimeout: vi.fn(() => 1),
        clearTimeout: vi.fn(),
      });
      mockObserver.observe.mockImplementationOnce(() => {
        throw new TypeError('observe failed');
      });

      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);
      const firstLoadHandler = listeners.get('load');

      expect(() => firstLoadHandler?.()).not.toThrow();
      expect(instrumentation.isEnabled()).toBe(false);
      expect(error).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringMatching(/enable failed at the load event/),
        expect.any(TypeError),
      );
      expect(documentRemoveEventListener).toHaveBeenCalledWith(
        'visibilitychange',
        expect.any(Function),
      );

      instrumentation.enable();
      const secondLoadHandler = listeners.get('load');
      // The stub never removes listeners, so a stale handler would also "work".
      expect(secondLoadHandler).not.toBe(firstLoadHandler);
      secondLoadHandler?.();

      expect(instrumentation.isEnabled()).toBe(true);
      expect(mockObserver.observe).toHaveBeenLastCalledWith({
        type: 'resource',
        buffered: true,
      });
    });
  });

  describe('load event handling', () => {
    const stubLoadingPage = ({
      windowRemoveEventListener = vi.fn(),
    }: {
      windowRemoveEventListener?: ReturnType<typeof vi.fn>;
    } = {}) => {
      const listeners = new Map();
      vi.stubGlobal('document', {
        readyState: 'loading',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      vi.stubGlobal('window', {
        PerformanceObserver: PerformanceObserverMock,
        addEventListener: vi.fn((event, handler) => {
          listeners.set(event, handler);
        }),
        removeEventListener: windowRemoveEventListener,
        setTimeout: vi.fn(() => 1),
        clearTimeout: vi.fn(),
      });
      return listeners;
    };

    it('removes the load handler when disabled before the load event', () => {
      const windowRemoveEventListener = vi.fn();
      const listeners = stubLoadingPage({ windowRemoveEventListener });
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      instrumentation.disable();

      expect(windowRemoveEventListener).toHaveBeenCalledWith(
        'load',
        listeners.get('load'),
      );
    });

    it('does not throw when the cleanup also fails after observe() fails from the load event', () => {
      const { error } = setupTestDiagLogger();
      const listeners = stubLoadingPage({
        windowRemoveEventListener: vi.fn(() => {
          throw new Error('cannot remove');
        }),
      });
      mockObserver.observe.mockImplementationOnce(() => {
        throw new TypeError('observe failed');
      });
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      expect(() => listeners.get('load')?.()).not.toThrow();

      expect(instrumentation.isEnabled()).toBe(false);
      expect(error).toHaveBeenCalledTimes(2);
      expect(error).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.stringMatching(/disable failed.*cannot remove/),
        expect.any(Error),
      );
    });
  });

  describe('Configuration', () => {
    it('should use default forceProcessingAfter of 1000ms', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry();
      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 1000 },
      );
    });

    it('should respect custom forceProcessingAfter', () => {
      instrumentation = new ResourceTimingInstrumentation({
        forceProcessingAfter: 500,
      });
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry();
      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 500 },
      );
    });

    it('should clamp batchSize: 0 to 1 so entries are still processed', () => {
      instrumentation = new ResourceTimingInstrumentation({ batchSize: 0 });
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry();
      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(1);
    });

    it('should clamp maxQueueSize: 0 to 1 so flush still triggers', () => {
      instrumentation = new ResourceTimingInstrumentation({ maxQueueSize: 0 });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
      ];
      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      // First entry fills the queue (size 1), flush fires synchronously
      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(1);
    });

    it('should clamp forceProcessingAfter: -1 to 0', () => {
      instrumentation = new ResourceTimingInstrumentation({
        forceProcessingAfter: -1,
      });
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry();
      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 0 },
      );
    });

    it('should clamp maxProcessingTime: -1 to 0 and reschedule remaining entries', () => {
      instrumentation = new ResourceTimingInstrumentation({
        maxProcessingTime: -1,
        batchSize: 100,
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
      ];
      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      // Time budget is 0, nothing emitted but entries rescheduled
      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(0);
      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });

    it('should respect maxProcessingTime and limit entries processed per chunk', () => {
      instrumentation = new ResourceTimingInstrumentation({
        maxProcessingTime: 0,
        batchSize: 100,
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
        createMockResourceEntry({ name: '3' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      // With maxProcessingTime: 0, time budget is exhausted immediately
      triggerIdleCallback(0);

      // No entries should be emitted since the time budget was 0
      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(0);
    });
  });

  describe('Filtering', () => {
    it('should capture all entries when initiatorTypes is not set', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1', initiatorType: 'script' }),
        createMockResourceEntry({ name: '2', initiatorType: 'fetch' }),
        createMockResourceEntry({ name: '3', initiatorType: 'img' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(3);
    });

    it('should only capture entries matching initiatorTypes', () => {
      instrumentation = new ResourceTimingInstrumentation({
        initiatorTypes: ['fetch', 'xmlhttprequest'],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1', initiatorType: 'script' }),
        createMockResourceEntry({ name: '2', initiatorType: 'fetch' }),
        createMockResourceEntry({ name: '3', initiatorType: 'xmlhttprequest' }),
        createMockResourceEntry({ name: '4', initiatorType: 'img' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe('2');
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe('3');
    });

    it('should capture no entries when initiatorTypes is empty', () => {
      instrumentation = new ResourceTimingInstrumentation({
        initiatorTypes: [],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1', initiatorType: 'script' }),
        createMockResourceEntry({ name: '2', initiatorType: 'fetch' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(0);
    });

    it('should ignore entries whose URL matches an ignoreUrls string', () => {
      instrumentation = new ResourceTimingInstrumentation({
        ignoreUrls: ['https://example.com/ignored.js'],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: 'https://example.com/ignored.js' }),
        createMockResourceEntry({ name: 'https://example.com/kept.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/kept.js',
      );
    });

    it('should ignore entries whose URL matches an ignoreUrls RegExp', () => {
      instrumentation = new ResourceTimingInstrumentation({
        ignoreUrls: [/analytics/],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: 'https://example.com/analytics.js' }),
        createMockResourceEntry({
          name: 'https://example.com/analytics/track',
        }),
        createMockResourceEntry({ name: 'https://example.com/app.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/app.js',
      );
    });

    it('should ignore entries whose URL is one of the export URLs in deps', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation, {
        exportUrls: [
          'https://collector.example/v1/logs',
          'https://collector.example/v1/traces',
        ],
      });

      const entries = [
        createMockResourceEntry({ name: 'https://collector.example/v1/logs' }),
        createMockResourceEntry({
          name: 'https://collector.example/v1/traces',
        }),
        // Matched exactly, not as a prefix
        createMockResourceEntry({
          name: 'https://collector.example/v1/logs/other',
        }),
        createMockResourceEntry({ name: 'https://example.com/app.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records.map((r) => r.attributes[ATTR_RESOURCE_URL])).toEqual([
        'https://collector.example/v1/logs/other',
        'https://example.com/app.js',
      ]);
    });

    it('should apply ignoreUrls together with the export URLs in deps', () => {
      instrumentation = new ResourceTimingInstrumentation({
        ignoreUrls: [/analytics/],
      });
      enableForTest(instrumentation, {
        exportUrls: ['https://collector.example/v1/logs'],
      });

      const entries = [
        createMockResourceEntry({ name: 'https://collector.example/v1/logs' }),
        createMockResourceEntry({ name: 'https://example.com/analytics.js' }),
        createMockResourceEntry({ name: 'https://example.com/app.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records.map((r) => r.attributes[ATTR_RESOURCE_URL])).toEqual([
        'https://example.com/app.js',
      ]);
    });

    it('should capture all entries when ignoreUrls is empty', () => {
      instrumentation = new ResourceTimingInstrumentation({ ignoreUrls: [] });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: 'https://example.com/a.js' }),
        createMockResourceEntry({ name: 'https://example.com/b.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(2);
    });

    it('should support multiple ignoreUrls patterns (string and RegExp)', () => {
      instrumentation = new ResourceTimingInstrumentation({
        ignoreUrls: ['https://example.com/exact.js', /tracking/],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: 'https://example.com/exact.js' }),
        createMockResourceEntry({ name: 'https://example.com/tracking.js' }),
        createMockResourceEntry({ name: 'https://example.com/kept.js' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/kept.js',
      );
    });

    it('should not ignore entries whose URL only contains a string pattern (strings match exactly, not as substrings)', () => {
      instrumentation = new ResourceTimingInstrumentation({
        ignoreUrls: ['analytics'],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: 'https://example.com/analytics.js' }),
        createMockResourceEntry({
          name: 'https://analytics.example.com/track',
        }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      // Neither URL equals the string 'analytics' exactly, so both are captured
      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(2);
    });

    it('should apply ignoreUrls and initiatorTypes filters together', () => {
      instrumentation = new ResourceTimingInstrumentation({
        initiatorTypes: ['fetch', 'script'],
        ignoreUrls: [/analytics/],
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({
          name: 'https://example.com/app.js',
          initiatorType: 'script',
        }),
        createMockResourceEntry({
          name: 'https://example.com/analytics.js',
          initiatorType: 'script',
        }),
        createMockResourceEntry({
          name: 'https://example.com/api/data',
          initiatorType: 'fetch',
        }),
        createMockResourceEntry({
          name: 'https://example.com/img.png',
          initiatorType: 'img',
        }),
        createMockResourceEntry({
          name: 'https://analytics.example.com/track',
          initiatorType: 'fetch',
        }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      // app.js passes both filters; analytics.js blocked by ignoreUrls;
      // api/data passes both; img.png blocked by initiatorTypes; track blocked by ignoreUrls
      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/app.js',
      );
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/api/data',
      );
    });
  });

  describe('Data Emission', () => {
    it('should emit log records with correct attributes', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry({
        name: 'https://example.com/script.js',
        duration: 50,
        transferSize: 1000,
      });

      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(10);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/script.js',
      );
      expect(records[0]?.attributes[ATTR_RESOURCE_DURATION]).toBe(50);
      expect(records[0]?.attributes[ATTR_RESOURCE_TRANSFER_SIZE]).toBe(1000);
      expect(
        (records[0] as unknown as { eventName: string } | undefined)?.eventName,
      ).toBe(RESOURCE_TIMING_EVENT_NAME);
    });

    it('should emit log records with correct context if registered', () => {
      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const TRACE_ID = '1aa6c4e2912022f20cc0f30e1cce1902';
      const SPAN_ID = '6e65f4fc04c216ec';
      const mockEntry = createMockResourceEntry({
        name: 'https://example.com/api/resource',
        fetchStart: 50,
        responseEnd: 1000,
      });
      const ctx = { traceId: TRACE_ID, spanId: SPAN_ID };
      const span = { spanContext: () => ctx } as Span;

      getNetworkContextRegistry().register(span, {
        key: 'https://example.com/api/resource',
        startPerfNow: 50,
        endPerfNow: 1000,
      });

      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(10);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe(
        'https://example.com/api/resource',
      );
      expect(records[0]?.attributes[ATTR_RESOURCE_FETCH_START]).toBe(50);
      expect(records[0]?.attributes[ATTR_RESOURCE_RESPONSE_END]).toBe(1000);
      expect(
        (records[0] as unknown as { eventName: string } | undefined)?.eventName,
      ).toBe(RESOURCE_TIMING_EVENT_NAME);
      expect(records[0]?.spanContext?.traceId).toBe(TRACE_ID);
      expect(records[0]?.spanContext?.spanId).toBe(SPAN_ID);
    });

    describe('document load context', () => {
      const LOAD_TRACE_ID = 'd'.repeat(32);
      const LOAD_SPAN_ID = 'd'.repeat(16);
      const FETCH_TRACE_ID = 'f'.repeat(32);
      const FETCH_SPAN_ID = 'f'.repeat(16);

      function makeSpan(traceId: string, spanId: string): Span {
        return { spanContext: () => ({ traceId, spanId }) } as Span;
      }

      function emit(entries: PerformanceResourceTiming[]) {
        observerCallback(
          createMockPerformanceObserverEntryList(entries),
          mockObserver as unknown as PerformanceObserver,
        );
        triggerIdleCallback(10);
        return inMemoryExporter.getFinishedLogRecords();
      }

      beforeEach(() => {
        setDocumentLoadContext(makeSpan(LOAD_TRACE_ID, LOAD_SPAN_ID), {
          startPerfNow: 10,
          endPerfNow: 500,
        });
        instrumentation = new ResourceTimingInstrumentation();
        enableForTest(instrumentation);
      });

      it('attaches it only to resources that finish inside the load interval', () => {
        const records = emit([
          createMockResourceEntry({
            name: 'https://example.com/app.js',
            fetchStart: 20,
            responseEnd: 300,
          }),
          createMockResourceEntry({
            name: 'https://example.com/late.js',
            fetchStart: 400,
            responseEnd: 600,
          }),
        ]);

        expect(records).toHaveLength(2);
        expect(records[0]?.spanContext?.spanId).toBe(LOAD_SPAN_ID);
        expect(records[0]?.spanContext?.traceId).toBe(LOAD_TRACE_ID);
        expect(records[1]?.spanContext).toBeUndefined();
      });

      it('lets a fetch/XHR span take precedence inside the load interval', () => {
        getNetworkContextRegistry().register(
          makeSpan(FETCH_TRACE_ID, FETCH_SPAN_ID),
          {
            key: 'https://example.com/api',
            startPerfNow: 50,
            endPerfNow: 200,
          },
        );

        const records = emit([
          createMockResourceEntry({
            name: 'https://example.com/api',
            fetchStart: 60,
            responseEnd: 150,
          }),
        ]);

        expect(records).toHaveLength(1);
        expect(records[0]?.spanContext?.spanId).toBe(FETCH_SPAN_ID);
      });

      it('keeps two same-URL resources apart by their timing', () => {
        getNetworkContextRegistry().register(
          makeSpan(FETCH_TRACE_ID, FETCH_SPAN_ID),
          {
            key: 'https://example.com/api',
            startPerfNow: 700,
            endPerfNow: 800,
          },
        );

        const records = emit([
          createMockResourceEntry({
            name: 'https://example.com/api',
            fetchStart: 100,
            responseEnd: 200,
          }),
          createMockResourceEntry({
            name: 'https://example.com/api',
            fetchStart: 710,
            responseEnd: 790,
          }),
          createMockResourceEntry({
            name: 'https://example.com/api',
            fetchStart: 900,
            responseEnd: 950,
          }),
        ]);

        expect(records).toHaveLength(3);
        expect(records[0]?.spanContext?.spanId).toBe(LOAD_SPAN_ID);
        expect(records[1]?.spanContext?.spanId).toBe(FETCH_SPAN_ID);
        expect(records[2]?.spanContext).toBeUndefined();
      });

      it('keeps the context for every resource of the load', () => {
        const records = emit([
          createMockResourceEntry({
            name: 'https://example.com/a.js',
            fetchStart: 20,
            responseEnd: 100,
          }),
          createMockResourceEntry({
            name: 'https://example.com/b.css',
            fetchStart: 30,
            responseEnd: 120,
          }),
        ]);

        expect(records).toHaveLength(2);
        expect(records[0]?.spanContext?.spanId).toBe(LOAD_SPAN_ID);
        expect(records[1]?.spanContext?.spanId).toBe(LOAD_SPAN_ID);
      });
    });

    it('should flush on visibility change', () => {
      const visibilityListeners: Array<() => void> = [];
      mockDocument.addEventListener = vi.fn((event, handler) => {
        if (event === 'visibilitychange') {
          visibilityListeners.push(handler as () => void);
        }
      });

      instrumentation = new ResourceTimingInstrumentation();
      enableForTest(instrumentation);

      const mockEntry = createMockResourceEntry();
      observerCallback(
        createMockPerformanceObserverEntryList([mockEntry]),
        mockObserver as unknown as PerformanceObserver,
      );

      // Simulate page becoming hidden
      mockDocument.hidden = true;
      for (const handler of visibilityListeners) {
        handler();
      }

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(1);
    });
  });

  describe('Queueing and Batching', () => {
    it('should flush synchronously when maxQueueSize is reached', () => {
      instrumentation = new ResourceTimingInstrumentation({
        maxQueueSize: 2,
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
        createMockResourceEntry({ name: '3' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe('1');
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe('2');
    });

    it('should reschedule remaining entries if _emitResource throws', () => {
      instrumentation = new ResourceTimingInstrumentation({ batchSize: 1 });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
      ];

      // Simulate _emitResource throwing (bypassing its own try/catch)
      vi.spyOn(
        instrumentation as unknown as { _emitResource: () => void },
        '_emitResource',
      ).mockImplementationOnce(() => {
        throw new Error('unexpected emit failure');
      });

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      expect(() => triggerIdleCallback(1000)).toThrow(
        'unexpected emit failure',
      );

      // finally block should have called _scheduleProcessing for the remaining entry
      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });

    it('should respect batchSize', () => {
      instrumentation = new ResourceTimingInstrumentation({
        batchSize: 2,
      });
      enableForTest(instrumentation);

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
        createMockResourceEntry({ name: '3' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(1000);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe('1');
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe('2');

      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });

    it('should process entries when the idle callback fires on its timeout', () => {
      instrumentation = new ResourceTimingInstrumentation({
        batchSize: 2,
      });
      instrumentation.enable();

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
        createMockResourceEntry({ name: '3' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      // Per spec, a callback run on its timeout gets timeRemaining() of 0
      triggerIdleCallback(0, true);

      const records = inMemoryExporter.getFinishedLogRecords();
      expect(records).toHaveLength(2);
      expect(records[0]?.attributes[ATTR_RESOURCE_URL]).toBe('1');
      expect(records[1]?.attributes[ATTR_RESOURCE_URL]).toBe('2');

      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });

    it('should stop a timed-out chunk when its positive processing budget is spent', () => {
      instrumentation = new ResourceTimingInstrumentation({
        maxProcessingTime: 5,
        batchSize: 100,
      });
      instrumentation.enable();

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
      ];
      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      vi.spyOn(performance, 'now')
        .mockReturnValue(5)
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0);

      triggerIdleCallback(0, true);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(1);
      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);

      triggerIdleCallback(0, true);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(2);
      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });

    it('should respect maxProcessingTime when the idle callback fires on its timeout', () => {
      instrumentation = new ResourceTimingInstrumentation({
        maxProcessingTime: 0,
        batchSize: 100,
      });
      instrumentation.enable();

      const entries = [
        createMockResourceEntry({ name: '1' }),
        createMockResourceEntry({ name: '2' }),
      ];

      observerCallback(
        createMockPerformanceObserverEntryList(entries),
        mockObserver as unknown as PerformanceObserver,
      );

      triggerIdleCallback(0, true);

      expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(0);
      expect(shimModule.requestIdleCallbackShim).toHaveBeenCalledTimes(2);
    });
  });
});

function createMockResourceEntry(
  overrides: Partial<PerformanceResourceTiming> = {},
): PerformanceResourceTiming {
  return {
    name: 'https://example.com/resource.js',
    entryType: 'resource',
    startTime: 0,
    duration: 100,
    initiatorType: 'script',
    nextHopProtocol: 'h2',
    renderBlockingStatus: 'non-blocking',
    responseStatus: 200,
    deliveryType: '',
    fetchStart: 0,
    domainLookupStart: 0,
    domainLookupEnd: 0,
    connectStart: 0,
    connectEnd: 0,
    secureConnectionStart: 0,
    requestStart: 0,
    responseStart: 0,
    responseEnd: 0,
    transferSize: 0,
    encodedBodySize: 0,
    decodedBodySize: 0,
    redirectStart: 0,
    redirectEnd: 0,
    workerStart: 0,
    toJSON: () => ({}),
    ...overrides,
  } as PerformanceResourceTiming;
}

function createMockPerformanceObserverEntryList(
  entries: PerformanceResourceTiming[],
): PerformanceObserverEntryList {
  return {
    getEntries: () => entries,
    getEntriesByName: () => [],
    getEntriesByType: () => entries,
  } as PerformanceObserverEntryList;
}
