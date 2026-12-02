/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Logger } from '@opentelemetry/api';
import { hrTimeToMilliseconds } from '@opentelemetry/core';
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
import { setupTestDiagLogger, setupTestLogExporter } from '#utils/test';
import { LongAnimationFrameInstrumentation } from './instrumentation.ts';
import {
  ATTR_LONG_ANIMATION_FRAME_BLOCKING_DURATION,
  ATTR_LONG_ANIMATION_FRAME_DURATION,
  ATTR_LONG_ANIMATION_FRAME_FIRST_UI_EVENT_TIMESTAMP,
  ATTR_LONG_ANIMATION_FRAME_RENDER_START,
  ATTR_LONG_ANIMATION_FRAME_SCRIPTS,
  ATTR_LONG_ANIMATION_FRAME_START_TIME,
  ATTR_LONG_ANIMATION_FRAME_STYLE_AND_LAYOUT_START,
  LONG_ANIMATION_FRAME_EVENT_NAME,
} from './semconv.ts';
import type {
  LongAnimationFrameEntry,
  LongAnimationFrameInstrumentationConfig,
} from './types.ts';

// The browser-native base starts off and enables on request, unlike the
// @opentelemetry/instrumentation base these tests were written against.
function createInstrumentation(
  config: LongAnimationFrameInstrumentationConfig = {},
): LongAnimationFrameInstrumentation {
  const created = new LongAnimationFrameInstrumentation(config);
  created.enable();
  return created;
}

describe('LongAnimationFrameInstrumentation', () => {
  let inMemoryExporter: InMemoryLogRecordExporter;
  let instrumentation: LongAnimationFrameInstrumentation;
  let observerCallback: PerformanceObserverCallback;
  let observe: ReturnType<typeof vi.fn>;
  let disconnect: ReturnType<typeof vi.fn>;
  let PerformanceObserverMock: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    inMemoryExporter = setupTestLogExporter();
  });

  beforeEach(() => {
    observe = vi.fn();
    disconnect = vi.fn();
    PerformanceObserverMock = vi.fn(function (
      this: unknown,
      callback: PerformanceObserverCallback,
    ) {
      observerCallback = callback;
      return { observe, disconnect };
    });
    Object.defineProperty(PerformanceObserverMock, 'supportedEntryTypes', {
      configurable: true,
      value: ['long-animation-frame'],
    });
    vi.stubGlobal('PerformanceObserver', PerformanceObserverMock);
  });

  afterEach(() => {
    instrumentation?.disable();
    inMemoryExporter.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('observes buffered long-animation-frame entries and emits their attributes as logs', () => {
    instrumentation = createInstrumentation();

    expect(observe).toHaveBeenCalledWith({
      type: 'long-animation-frame',
      buffered: true,
    });

    const entry = createLongAnimationFrameEntry();
    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const records = inMemoryExporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      eventName: LONG_ANIMATION_FRAME_EVENT_NAME,
      attributes: {
        [ATTR_LONG_ANIMATION_FRAME_START_TIME]: 100,
        [ATTR_LONG_ANIMATION_FRAME_DURATION]: 320,
        [ATTR_LONG_ANIMATION_FRAME_BLOCKING_DURATION]: 250,
        [ATTR_LONG_ANIMATION_FRAME_RENDER_START]: 120,
        [ATTR_LONG_ANIMATION_FRAME_STYLE_AND_LAYOUT_START]: 130,
        [ATTR_LONG_ANIMATION_FRAME_FIRST_UI_EVENT_TIMESTAMP]: 100,
        [ATTR_LONG_ANIMATION_FRAME_SCRIPTS]: [
          {
            start_time: 110,
            duration: 200,
            execution_start: 120,
            invoker: 'script',
            invoker_type: 'classic-script',
            source_url: 'https://example.com/app.js',
            source_function_name: 'render',
            source_char_position: 12,
            pause_duration: 10,
            forced_style_and_layout_duration: 40,
            window_attribution: 'self',
          },
        ],
      },
    });
  });

  it('does not repeat the constants the event name already carries', () => {
    instrumentation = createInstrumentation();

    observerCallback(createEntryList([createLongAnimationFrameEntry()]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes).not.toHaveProperty(
      'browser.long_animation_frame.name',
    );
    expect(record?.attributes).not.toHaveProperty(
      'browser.long_animation_frame.entry_type',
    );

    const [script] = (record?.attributes?.[ATTR_LONG_ANIMATION_FRAME_SCRIPTS] ??
      []) as Array<Record<string, unknown>>;
    expect(script).not.toHaveProperty('name');
    expect(script).not.toHaveProperty('entry_type');
  });

  it('emits invoker and source_url unchanged when sanitizeUrl is disabled', () => {
    instrumentation = createInstrumentation({
      sanitizeUrl: undefined,
    });
    const entry = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({
          invoker: 'DOMWindow.onclick',
          invokerType: 'event-listener',
          sourceURL: 'https://app.example/account/reset?token=s3cret#step2',
        }),
      ],
    });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({
        invoker: 'DOMWindow.onclick',
        source_url: 'https://app.example/account/reset?token=s3cret#step2',
      }),
    ]);
  });

  it('sanitizes source_url with defaultSanitizeUrl when nothing is configured', () => {
    instrumentation = createInstrumentation();

    const entry = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({
          invoker: 'DOMWindow.onclick',
          invokerType: 'event-listener',
          sourceURL: 'https://app.example/account/reset?token=s3cret',
        }),
      ],
    });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({
        invoker: 'DOMWindow.onclick',
        source_url: 'https://app.example/account/reset?token=REDACTED',
      }),
    ]);
  });

  it('does not hand an invoker that is not a URL to a sanitizer that parses it', () => {
    const sanitizeUrl = vi.fn((url: string) => new URL(url).href);
    instrumentation = createInstrumentation({ sanitizeUrl });
    const entry = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({
          invoker: 'DOMWindow.onclick',
          invokerType: 'event-listener',
          sourceURL: 'https://app.example/app.js',
        }),
        createScriptEntry({
          invoker: 'https://app.example/late.js?token=s3cret',
          invokerType: 'module-script',
          sourceURL: 'https://app.example/late.js',
        }),
      ],
    });

    expect(() =>
      observerCallback(createEntryList([entry]), {
        disconnect,
      } as unknown as PerformanceObserver),
    ).not.toThrow();

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({
        invoker: 'DOMWindow.onclick',
        invoker_type: 'event-listener',
        source_url: 'https://app.example/app.js',
      }),
      expect.objectContaining({
        invoker: 'https://app.example/late.js?token=s3cret',
        invoker_type: 'module-script',
        source_url: 'https://app.example/late.js',
      }),
    ]);
    // The two source URLs and the URL-valued invoker, and nothing else.
    expect(sanitizeUrl).toHaveBeenCalledTimes(3);
    expect(sanitizeUrl).not.toHaveBeenCalledWith('DOMWindow.onclick');
  });

  it('does not hand an unresolved source_url to sanitizeUrl', () => {
    const sanitizeUrl = vi.fn((url: string) => new URL(url).href);
    instrumentation = createInstrumentation({ sanitizeUrl });
    const entry = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({
          invoker: 'Window.setTimeout',
          invokerType: 'user-callback',
          sourceURL: '',
        }),
      ],
    });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({
        invoker: 'Window.setTimeout',
        source_url: '',
      }),
    ]);
    expect(sanitizeUrl).not.toHaveBeenCalled();
  });

  it('keeps emitting the frames that follow an entry that fails', () => {
    const error = new Error('sanitizer rejected the URL');
    const sanitizeUrl = vi.fn((url: string): string => {
      if (url.includes('boom')) {
        throw error;
      }
      return url;
    });
    instrumentation = createInstrumentation({ sanitizeUrl });
    const diagError = spyOnDiagError(instrumentation);

    const broken = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({ sourceURL: 'https://app.example/boom.js' }),
      ],
    });
    const healthy = createLongAnimationFrameEntry({
      scripts: [createScriptEntry({ sourceURL: 'https://app.example/ok.js' })],
    });

    expect(() =>
      observerCallback(createEntryList([broken, healthy]), {
        disconnect,
      } as unknown as PerformanceObserver),
    ).not.toThrow();

    const records = inMemoryExporter.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({ source_url: 'https://app.example/ok.js' }),
    ]);
    expect(diagError).toHaveBeenCalledWith(
      'Failed to process long-animation-frame entry',
      error,
    );
  });

  it('applies sanitizeUrl to invoker and source_url', () => {
    const sanitizeUrl = vi.fn((url: string) =>
      url.replace('token=s3cret', 'token=REDACTED'),
    );
    instrumentation = createInstrumentation({ sanitizeUrl });
    const entry = createLongAnimationFrameEntry({
      scripts: [
        createScriptEntry({
          invoker: 'https://app.example/account/reset?token=s3cret',
          sourceURL: 'https://app.example/account/reset?token=s3cret#step2',
        }),
      ],
    });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes[ATTR_LONG_ANIMATION_FRAME_SCRIPTS]).toEqual([
      expect.objectContaining({
        invoker: 'https://app.example/account/reset?token=REDACTED',
        source_url: 'https://app.example/account/reset?token=REDACTED#step2',
      }),
    ]);
    expect(sanitizeUrl).toHaveBeenCalledTimes(2);
  });

  it('uses the entry start time as the log timestamp', () => {
    instrumentation = createInstrumentation();
    const emitSpy = vi.spyOn(
      (instrumentation as unknown as { logger: Logger }).logger,
      'emit',
    );
    const entry = createLongAnimationFrameEntry({ startTime: 456 });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    // Passed as the raw performance.now()-based value, so the logs SDK
    // converts it to epoch time with its own time origin handling.
    expect(emitSpy).toHaveBeenCalledWith(
      expect.objectContaining({ timestamp: 456 }),
    );
    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record).toBeDefined();
    if (!record) {
      return;
    }
    expect(hrTimeToMilliseconds(record.hrTime)).toBe(
      performance.timeOrigin + 456,
    );
  });

  it('stays disabled and logs a diag error when PerformanceObserver is unavailable', () => {
    vi.stubGlobal('PerformanceObserver', undefined);
    instrumentation = new LongAnimationFrameInstrumentation();
    const diagError = spyOnDiagError(instrumentation);

    instrumentation.enable();

    expect(instrumentation.isEnabled()).toBe(false);
    expect(diagError).toHaveBeenCalledWith(
      expect.stringContaining('init failed'),
      expect.any(Error),
    );
  });

  it('stays disabled and logs a diag error when supported entry types are unavailable', () => {
    Object.defineProperty(PerformanceObserverMock, 'supportedEntryTypes', {
      configurable: true,
      value: undefined,
    });
    instrumentation = new LongAnimationFrameInstrumentation();
    const diagError = spyOnDiagError(instrumentation);

    instrumentation.enable();

    expect(instrumentation.isEnabled()).toBe(false);
    expect(diagError).toHaveBeenCalledWith(
      expect.stringContaining('init failed'),
      expect.any(Error),
    );
  });

  it('stays disabled and reports the unsupported entry type at debug level', () => {
    Object.defineProperty(PerformanceObserverMock, 'supportedEntryTypes', {
      configurable: true,
      value: ['resource'],
    });
    const { debug, error } = setupTestDiagLogger();
    instrumentation = new LongAnimationFrameInstrumentation();

    instrumentation.enable();

    expect(instrumentation.isEnabled()).toBe(false);
    expect(PerformanceObserverMock).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining(
        'does not support the "long-animation-frame" entry type',
      ),
      expect.any(Error),
    );
  });

  it('disconnects the observer and can be enabled again', () => {
    instrumentation = createInstrumentation();

    instrumentation.disable();
    instrumentation.disable();
    instrumentation.enable();

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(PerformanceObserverMock).toHaveBeenCalledTimes(2);
  });

  it('replays buffered entries on the first enable only', () => {
    instrumentation = createInstrumentation();

    instrumentation.disable();
    instrumentation.enable();

    expect(observe).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenNthCalledWith(1, {
      type: 'long-animation-frame',
      buffered: true,
    });
    expect(observe).toHaveBeenNthCalledWith(2, {
      type: 'long-animation-frame',
      buffered: false,
    });
  });

  it('keeps the buffered replay pending when the first observe fails', () => {
    observe.mockImplementationOnce(() => {
      throw new Error('observe failed');
    });
    instrumentation = new LongAnimationFrameInstrumentation();
    spyOnDiagError(instrumentation);

    // The failed enable rolls back to `disabled`, so this second enable() runs
    // `_onEnable()` again instead of being ignored.
    instrumentation.enable();
    instrumentation.enable();

    expect(instrumentation.isEnabled()).toBe(true);
    expect(observe).toHaveBeenNthCalledWith(2, {
      type: 'long-animation-frame',
      buffered: true,
    });
  });

  it('does not emit a queued callback after being disabled', () => {
    instrumentation = createInstrumentation();
    instrumentation.disable();

    observerCallback(createEntryList([createLongAnimationFrameEntry()]), {
      disconnect,
    } as unknown as PerformanceObserver);

    expect(inMemoryExporter.getFinishedLogRecords()).toHaveLength(0);
  });

  it('omits scripts when the browser does not provide an array', () => {
    instrumentation = createInstrumentation();
    const entry = createLongAnimationFrameEntry();
    Object.defineProperty(entry, 'scripts', { value: undefined });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes).not.toHaveProperty(
      ATTR_LONG_ANIMATION_FRAME_SCRIPTS,
    );
  });

  it('omits scripts when the frame has no script entries', () => {
    instrumentation = createInstrumentation();
    const entry = createLongAnimationFrameEntry({ scripts: [] });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes).not.toHaveProperty(
      ATTR_LONG_ANIMATION_FRAME_SCRIPTS,
    );
  });

  it('omits the time attributes the spec reports as 0 when they have no value', () => {
    instrumentation = createInstrumentation();
    const entry = createLongAnimationFrameEntry({
      renderStart: 0,
      styleAndLayoutStart: 0,
      firstUIEventTimestamp: 0,
    });

    observerCallback(createEntryList([entry]), {
      disconnect,
    } as unknown as PerformanceObserver);

    const [record] = inMemoryExporter.getFinishedLogRecords();
    expect(record?.attributes).not.toHaveProperty(
      ATTR_LONG_ANIMATION_FRAME_RENDER_START,
    );
    expect(record?.attributes).not.toHaveProperty(
      ATTR_LONG_ANIMATION_FRAME_STYLE_AND_LAYOUT_START,
    );
    expect(record?.attributes).not.toHaveProperty(
      ATTR_LONG_ANIMATION_FRAME_FIRST_UI_EVENT_TIMESTAMP,
    );
    // The attributes that are always meaningful are still there.
    expect(record?.attributes).toMatchObject({
      [ATTR_LONG_ANIMATION_FRAME_START_TIME]: 100,
      [ATTR_LONG_ANIMATION_FRAME_DURATION]: 320,
      [ATTR_LONG_ANIMATION_FRAME_BLOCKING_DURATION]: 250,
    });
  });

  it('rolls back to disabled and logs when the observer cannot start', () => {
    observe.mockImplementation(() => {
      throw new Error('observe failed');
    });
    instrumentation = new LongAnimationFrameInstrumentation();
    const diagError = spyOnDiagError(instrumentation);

    expect(() => instrumentation.enable()).not.toThrow();

    expect(instrumentation.isEnabled()).toBe(false);
    expect(diagError).toHaveBeenCalledWith(
      'enable failed: observe failed',
      expect.any(Error),
    );
  });
});

function spyOnDiagError(
  instrumentation: LongAnimationFrameInstrumentation,
): ReturnType<typeof vi.fn> {
  return vi
    .spyOn(
      (
        instrumentation as unknown as {
          _diag: { error: (...args: unknown[]) => void };
        }
      )._diag,
      'error',
    )
    .mockImplementation(() => {});
}

function createEntryList(
  entries: LongAnimationFrameEntry[],
): PerformanceObserverEntryList {
  return {
    getEntries: () => entries,
    getEntriesByName: () => entries,
    getEntriesByType: () => entries,
  } as PerformanceObserverEntryList;
}

function createLongAnimationFrameEntry(
  overrides: Partial<LongAnimationFrameEntry> = {},
): LongAnimationFrameEntry {
  return {
    name: 'frame',
    entryType: 'long-animation-frame',
    startTime: 100,
    duration: 320,
    renderStart: 120,
    styleAndLayoutStart: 130,
    blockingDuration: 250,
    firstUIEventTimestamp: 100,
    scripts: [createScriptEntry()],
    toJSON: () => ({}),
    ...overrides,
  };
}

function createScriptEntry(
  overrides: Partial<LongAnimationFrameEntry['scripts'][number]> = {},
): LongAnimationFrameEntry['scripts'][number] {
  return {
    name: 'app.js',
    entryType: 'script',
    startTime: 110,
    duration: 200,
    executionStart: 120,
    invoker: 'script',
    invokerType: 'classic-script',
    sourceURL: 'https://example.com/app.js',
    sourceFunctionName: 'render',
    sourceCharPosition: 12,
    pauseDuration: 10,
    forcedStyleAndLayoutDuration: 40,
    windowAttribution: 'self',
    window: null,
    toJSON: () => ({}),
    ...overrides,
  } as LongAnimationFrameEntry['scripts'][number];
}
