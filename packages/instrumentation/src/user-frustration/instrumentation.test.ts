/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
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
import {
  callWithTracingSuppressed,
  enableForTest,
  setupTestDiagLogger,
  setupTestLogExporter,
} from '#utils/test';
import { UserFrustrationInstrumentation } from './instrumentation.ts';
import {
  DEAD_CLICK_EVENT_NAME,
  ERROR_CLICK_EVENT_NAME,
  RAGE_CLICK_EVENT_NAME,
} from './semconv.ts';

describe('UserFrustrationInstrumentation', () => {
  let exporter: InMemoryLogRecordExporter;
  let instrumentation: UserFrustrationInstrumentation | undefined;

  beforeAll(() => {
    exporter = setupTestLogExporter();
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    vi.spyOn(performance, 'now').mockImplementation(
      () => Date.now() - Date.parse('2026-01-01T00:00:00.000Z'),
    );
    vi.stubGlobal(
      'PerformanceObserver',
      class {
        observe(): void {}
        disconnect(): void {}
        takeRecords(): PerformanceEntryList {
          return [];
        }
      },
    );
    exporter.reset();
  });

  afterEach(() => {
    instrumentation?.disable();
    instrumentation = undefined;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const enable = (config = {}) => {
    instrumentation = new UserFrustrationInstrumentation(config);
    enableForTest(instrumentation);
  };

  const click = (element: Element, x = 10, y = 20) => {
    element.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        clientX: x,
        clientY: y,
      }),
    );
    element.dispatchEvent(
      new MouseEvent('click', { bubbles: true, clientX: x, clientY: y }),
    );
  };

  const records = () => exporter.getFinishedLogRecords();
  const flush = () => vi.runAllTimers();

  it('emits a dead-click log at the original click timestamp', () => {
    enable();
    const button = document.createElement('button');
    button.setAttribute('data-otel-user-action', 'save');
    document.body.append(button);

    click(button);
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      eventName: DEAD_CLICK_EVENT_NAME,
      attributes: {
        'browser.user_action.target': 'button',
        'browser.user_action.name': 'save',
        'browser.user_action.click_count': 1,
      },
      hrTime: [1767225600, 0],
    });
  });

  it('reports a rage-click burst once and does not report its individual dead clicks', () => {
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button, 10, 20);
    vi.advanceTimersByTime(50);
    click(button, 15, 25);
    vi.advanceTimersByTime(50);
    click(button, 20, 30);
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]?.eventName).toBe(RAGE_CLICK_EVENT_NAME);
    expect(records()[0]?.attributes['browser.user_action.click_count']).toBe(3);
    expect(records()[0]?.attributes['browser.user_action.duration_ms']).toBe(
      100,
    );
  });

  it('credits a DOM response and does not report a dead click', async () => {
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    document.body.append(document.createElement('output'));
    await Promise.resolve();
    flush();

    expect(records()).toHaveLength(0);
  });

  it('credits delayed DOM feedback within the default response window', async () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable();
    button.addEventListener('click', () => {
      setTimeout(() => {
        document.body.append(document.createElement('output'));
      }, 300);
    });

    click(button);
    await vi.advanceTimersByTimeAsync(300);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('reports an inert click when activity starts after the configured window', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response())),
    );
    const button = document.createElement('button');
    document.body.append(button);
    enable({ responseWindowMs: 200 });

    click(button);
    vi.advanceTimersByTime(300);
    void fetch('/poll');
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      DEAD_CLICK_EVENT_NAME,
    ]);
  });

  it('counts an unrelated fetch starting inside the window as page activity', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const button = document.createElement('button');
    document.body.append(button);
    enable();
    setTimeout(() => {
      void fetch('/poll');
    }, 300);

    click(button);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('credits a fetch start as a page response', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response())),
    );
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    void fetch('/response');
    flush();

    expect(records()).toHaveLength(0);
  });

  it('credits an XHR send as a page response', () => {
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    new XMLHttpRequest().send();
    flush();

    expect(records()).toHaveLength(0);
  });

  it('does not credit suppressed fetch or XHR requests', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response())),
    );
    vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => {});
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    callWithTracingSuppressed(() => {
      void fetch('/export');
      new XMLHttpRequest().send();
    });
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]?.eventName).toBe(DEAD_CLICK_EVENT_NAME);
  });

  it('credits a resource performance entry as a page response', () => {
    let callback: PerformanceObserverCallback | undefined;
    class TestPerformanceObserver {
      constructor(next: PerformanceObserverCallback) {
        callback = next;
      }
      observe(): void {}
      disconnect(): void {}
      takeRecords(): PerformanceEntryList {
        return [];
      }
    }
    vi.stubGlobal('PerformanceObserver', TestPerformanceObserver);
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    callback?.(
      {
        getEntries: () => [
          { entryType: 'resource', initiatorType: 'script', startTime: 0 },
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    );
    flush();

    expect(records()).toHaveLength(0);
  });

  it('does not credit a resource entry that predates the click', () => {
    let callback: PerformanceObserverCallback | undefined;
    class TestPerformanceObserver {
      constructor(next: PerformanceObserverCallback) {
        callback = next;
      }
      observe(): void {}
      disconnect(): void {}
      takeRecords(): PerformanceEntryList {
        return [];
      }
    }
    vi.stubGlobal('PerformanceObserver', TestPerformanceObserver);
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    vi.advanceTimersByTime(10);
    click(button);
    callback?.(
      {
        getEntries: () => [
          { entryType: 'resource', initiatorType: 'script', startTime: 0 },
        ],
      } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    );
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]?.eventName).toBe(DEAD_CLICK_EVENT_NAME);
  });

  it('keeps a click eligible for a response window longer than the burst gap', async () => {
    enable({ burstMaxGapMs: 50, responseWindowMs: 200 });
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    vi.advanceTimersByTime(50);
    document.body.append(document.createElement('output'));
    await Promise.resolve();
    flush();

    expect(records()).toHaveLength(0);
  });

  it('uses defaults for invalid thresholds', () => {
    const { warn } = setupTestDiagLogger();
    enable({ rageClickThreshold: 1, burstMaxGapMs: -1 });
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    vi.advanceTimersByTime(10);
    click(button);
    vi.advanceTimersByTime(10);
    click(button);
    flush();

    expect(records()[0]?.eventName).toBe(RAGE_CLICK_EVENT_NAME);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('does not call a text-selection burst a rage click', () => {
    let selection = '';
    vi.spyOn(window, 'getSelection').mockImplementation(
      () => ({ toString: () => selection }) as Selection,
    );
    enable({ rageClickThreshold: 2 });
    const button = document.createElement('button');
    document.body.append(button);

    button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    selection = 'selected';
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    click(button);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('does not call a scrolled burst a rage click', () => {
    enable({ rageClickThreshold: 2 });
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    document.dispatchEvent(new Event('scroll', { bubbles: true }));
    click(button);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('can be enabled again after disable', () => {
    enable();
    instrumentation?.disable();
    instrumentation?.enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    flush();

    expect(records()).toHaveLength(1);
  });

  it('reports only an error click when a single click throws', () => {
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    window.dispatchEvent(new Event('error'));
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      ERROR_CLICK_EVENT_NAME,
    ]);
  });

  it('reports a rage burst and its throwing click without dead clicks', () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable();

    click(button);
    vi.advanceTimersByTime(50);
    click(button);
    vi.advanceTimersByTime(50);
    click(button);
    window.dispatchEvent(new Event('error'));
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      RAGE_CLICK_EVENT_NAME,
      ERROR_CLICK_EVENT_NAME,
    ]);
    expect(records()[1]?.hrTime).toEqual([1767225600, 100000000]);
  });

  it('does not report native controls that react without page activity', () => {
    enable();
    const input = document.createElement('input');
    input.type = 'text';
    document.body.append(input);

    click(input);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('stops pending reports when disabled', () => {
    enable();
    const button = document.createElement('button');
    document.body.append(button);

    click(button);
    instrumentation?.disable();
    vi.advanceTimersByTime(1000);

    expect(records()).toHaveLength(0);
  });
});
