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
        composed: true,
      }),
    );
    element.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        clientX: x,
        clientY: y,
        composed: true,
        detail: 1,
      }),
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
        'browser.tag_name': 'BUTTON',
        'browser.element.attributes': { 'user-action': 'save' },
        'browser.page.x': 10,
        'browser.page.y': 20,
        'browser.user_action.click_count': 1,
      },
      hrTime: [1767225600, 0],
    });
  });

  it('resolves an action label across nested shadow hosts', () => {
    const host = document.createElement('outer-control');
    host.setAttribute('data-otel-user-action', 'save');
    host.setAttribute('data-otel-private', 'discard');
    host.id = 'private-id';
    const nestedHost = document.createElement('inner-control');
    host.attachShadow({ mode: 'open' }).append(nestedHost);
    const button = document.createElement('button');
    button.className = 'private-class';
    nestedHost.attachShadow({ mode: 'open' }).append(button);
    document.body.append(host);
    enable();

    click(button);
    flush();

    expect(records()).toHaveLength(1);
    const attributes = records()[0]?.attributes;
    expect(attributes?.['browser.element.attributes']).toEqual({
      'user-action': 'save',
    });
    expect(attributes?.['browser.user_action.element_path']).toBe(
      'html > body > outer-control > ::shadow > inner-control > ::shadow > button',
    );
    expect(attributes).not.toHaveProperty(['browser.css_selector']);
  });

  it('uses the nearest literal configured attribute without collecting others', () => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-otel-action:kind', 'outer');
    const button = document.createElement('button');
    button.setAttribute('data-otel-action:kind', 'inner');
    button.setAttribute('data-otel-user-action', 'not configured');
    wrapper.append(button);
    document.body.append(wrapper);
    enable({ dataAttributeName: 'data-otel-action:kind' });

    click(button);
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]?.attributes['browser.element.attributes']).toEqual({
      'action:kind': 'inner',
    });
  });

  it.each(['aria-disabled', 'disabled'])(
    'does not label clicks inside a %s control',
    (attribute) => {
      const wrapper = document.createElement('div');
      wrapper.setAttribute('data-otel-user-action', 'outer');
      const button = document.createElement('button');
      button.setAttribute(attribute, 'true');
      const child = document.createElement('span');
      child.setAttribute('data-otel-user-action', 'inner');
      button.append(child);
      wrapper.append(button);
      document.body.append(wrapper);
      enable();

      click(child);
      flush();

      expect(records()).toHaveLength(1);
      expect(
        records()[0]?.attributes['browser.element.attributes'],
      ).toBeUndefined();
    },
  );

  it('reports page coordinates but groups by client coordinates', () => {
    let scrollOffset = 100;
    vi.spyOn(MouseEvent.prototype, 'pageX', 'get').mockImplementation(function (
      this: MouseEvent,
    ) {
      return this.clientX + scrollOffset;
    });
    vi.spyOn(MouseEvent.prototype, 'pageY', 'get').mockReturnValue(220);
    const button = document.createElement('button');
    document.body.append(button);
    enable({ rageClickThreshold: 2 });

    click(button);
    scrollOffset = 300;
    click(button);
    flush();

    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({
      eventName: RAGE_CLICK_EVENT_NAME,
      attributes: { 'browser.page.x': 110, 'browser.page.y': 220 },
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
    const container = document.createElement('div');
    const button = document.createElement('button');
    container.append(button);
    document.body.append(container);

    click(button);
    container.append(document.createElement('output'));
    await Promise.resolve();
    flush();

    expect(records()).toHaveLength(0);
  });

  it('credits delayed DOM feedback within the default response window', async () => {
    const container = document.createElement('div');
    const button = document.createElement('button');
    container.append(button);
    document.body.append(container);
    enable();
    button.addEventListener('click', () => {
      setTimeout(() => {
        container.append(document.createElement('output'));
      }, 300);
    });

    click(button);
    await vi.advanceTimersByTimeAsync(300);
    flush();

    expect(records()).toHaveLength(0);
  });

  it('does not credit an unrelated DOM mutation', async () => {
    const container = document.createElement('div');
    const button = document.createElement('button');
    container.append(button);
    document.body.append(container);
    const unrelated = document.createElement('div');
    document.body.append(unrelated);
    enable();

    click(button);
    unrelated.append(document.createElement('output'));
    await Promise.resolve();
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      DEAD_CLICK_EVENT_NAME,
    ]);
  });

  it('credits feedback inside an open shadow root', async () => {
    const host = document.createElement('demo-control');
    const root = host.attachShadow({ mode: 'open' });
    const container = document.createElement('div');
    const button = document.createElement('button');
    container.append(button);
    root.append(container);
    document.body.append(host);
    enable();

    click(button);
    container.append(document.createElement('output'));
    await Promise.resolve();
    flush();

    expect(records()).toHaveLength(0);
  });

  it.each(['pushState', 'replaceState'] as const)(
    'credits history.%s as a response',
    (method) => {
      const button = document.createElement('button');
      document.body.append(button);
      enable();

      click(button);
      history[method]({}, '', '?step=2');
      flush();

      expect(records()).toHaveLength(0);
    },
  );

  it.each(['popstate', 'hashchange', 'navigate'])(
    'credits the %s navigation event as a response',
    (eventName) => {
      const navigation = new EventTarget();
      vi.stubGlobal('navigation', navigation);
      const button = document.createElement('button');
      document.body.append(button);
      enable();

      click(button);
      (eventName === 'navigate' ? navigation : window).dispatchEvent(
        new Event(eventName),
      );
      flush();

      expect(records()).toHaveLength(0);
    },
  );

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
    const container = document.createElement('div');
    const button = document.createElement('button');
    container.append(button);
    document.body.append(container);

    click(button);
    vi.advanceTimersByTime(50);
    container.append(document.createElement('output'));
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
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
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

  it('keeps the click-time URL when navigation precedes an error', () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable();
    const clickUrl = location.href;

    click(button);
    history.pushState({}, '', '?after-click=1');
    window.dispatchEvent(new Event('error'));
    flush();

    expect(records()[0]?.eventName).toBe(ERROR_CLICK_EVENT_NAME);
    expect(records()[0]?.attributes['browser.document.url.full']).toBe(
      clickUrl,
    );
    history.replaceState({}, '', clickUrl);
  });

  it('attributes an error inside its window even after the burst gap', () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable({ burstMaxGapMs: 100 });

    click(button);
    vi.advanceTimersByTime(200);
    window.dispatchEvent(new Event('error'));
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      ERROR_CLICK_EVENT_NAME,
    ]);
  });

  it('does not attribute an error outside its window', () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable();

    click(button);
    vi.advanceTimersByTime(750);
    window.dispatchEvent(new Event('error'));
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      DEAD_CLICK_EVENT_NAME,
    ]);
  });

  it.each(['button', 'input'] as const)(
    'does not report a reset %s as a dead click',
    (tagName) => {
      const control = document.createElement(tagName);
      control.type = 'reset';
      document.body.append(control);
      enable();

      click(control);
      flush();

      expect(records()).toHaveLength(0);
    },
  );

  it('ignores stale right-button pointer state on keyboard activation', () => {
    const button = document.createElement('button');
    document.body.append(button);
    enable();

    button.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 2 }),
    );
    vi.advanceTimersByTime(100);
    document.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(550);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
    flush();

    expect(records().map((record) => record.eventName)).toEqual([
      DEAD_CLICK_EVENT_NAME,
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
