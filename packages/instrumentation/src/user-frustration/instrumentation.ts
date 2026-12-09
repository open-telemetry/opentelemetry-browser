/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Attributes, LogRecord } from '@opentelemetry/api';
import { context, SeverityNumber } from '@opentelemetry/api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import { version } from '../../package.json' with { type: 'json' };
import {
  ATTR_PAGE_X,
  ATTR_PAGE_Y,
  ATTR_TAG_NAME,
  ATTR_TAGS,
} from '../user-action/semconv.ts';
import { isTracingSuppressed } from '../utils/isTracingSuppressed.ts';
import {
  ATTR_CLICK_COUNT,
  ATTR_DURATION_MS,
  ATTR_ELEMENT_PATH,
  DEAD_CLICK_EVENT_NAME,
  ERROR_CLICK_EVENT_NAME,
  RAGE_CLICK_EVENT_NAME,
} from './semconv.ts';
import type {
  UserFrustrationInstrumentationConfig,
  UserFrustrationThresholds,
} from './types.ts';

const DEFAULT_THRESHOLDS: UserFrustrationThresholds = {
  burstMaxGapMs: 1000,
  burstMaxRadiusPx: 100,
  rageClickThreshold: 3,
  responseWindowMs: 500,
};
const DEFAULT_DATA_ATTRIBUTE_NAME = 'data-otel-user-action';
const RESPONSIVE_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'radio',
  'range',
  'reset',
  'submit',
]);
const MAX_ELEMENT_PATH_DEPTH = 8;
const MAX_ELEMENT_PATH_LENGTH = 120;
const TRUNCATED_PATH_PREFIX = '... > ';

type SignalType = 'rage_click' | 'dead_click' | 'error_click';
type Click = {
  target: Element;
  elementPath: string;
  actionAttribute?: Record<string, string>;
  clientX: number;
  clientY: number;
  pageX: number;
  pageY: number;
  time: number;
  timestamp: number;
  gotResponse: boolean;
  threwError: boolean;
  changedSelection: boolean;
  scrolled: boolean;
};

/** Reports rage, dead, and error clicks as OpenTelemetry log records. */
export class UserFrustrationInstrumentation extends InstrumentationBase<UserFrustrationInstrumentationConfig> {
  private _thresholds = DEFAULT_THRESHOLDS;
  private _pointerDown: { time: number; selection: string } | undefined;
  private _lastResponseTime: number | undefined;
  private _lastScrollTime: number | undefined;
  private _clicksAwaitingResponse: Click[] = [];
  private _burst: Click[] = [];
  private _burstTimeout: ReturnType<typeof setTimeout> | undefined;
  private _flushTimeouts = new Set<ReturnType<typeof setTimeout>>();
  private _mutationObserver: MutationObserver | undefined;
  private _performanceObserver: PerformanceObserver | undefined;

  constructor(config: UserFrustrationInstrumentationConfig = {}) {
    super(
      '@opentelemetry/browser-instrumentation/user-frustration',
      version,
      config,
    );
  }

  protected override _init(): void {
    this._wrap(globalThis, 'fetch', (original) => {
      const instrumentation = this;
      return function patchedFetch(
        this: typeof globalThis,
        ...args: Parameters<typeof fetch>
      ): ReturnType<typeof fetch> {
        if (
          instrumentation.isEnabled() &&
          !isTracingSuppressed(context.active())
        ) {
          instrumentation._markResponse();
        }
        return original.apply(this, args);
      };
    });
    this._wrap(XMLHttpRequest.prototype, 'send', (original) => {
      const instrumentation = this;
      return function patchedSend(
        this: XMLHttpRequest,
        ...args: Parameters<XMLHttpRequest['send']>
      ): ReturnType<XMLHttpRequest['send']> {
        if (
          instrumentation.isEnabled() &&
          !isTracingSuppressed(context.active())
        ) {
          instrumentation._markResponse();
        }
        return original.apply(this, args);
      };
    });
  }

  protected override _onEnable(): void {
    this._thresholds = this._resolveThresholds();
    this._mutationObserver = new MutationObserver(() => this._markResponse());
    this._mutationObserver.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    this._performanceObserver = new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries()) {
        const resource = entry as PerformanceResourceTiming;
        if (
          resource.entryType !== 'resource' ||
          resource.initiatorType === 'fetch' ||
          resource.initiatorType === 'xmlhttprequest'
        ) {
          continue;
        }
        this._lastResponseTime = resource.startTime;
        this._clicksAwaitingResponse.forEach((click) => {
          if (
            resource.startTime >= click.time &&
            resource.startTime - click.time <= this._thresholds.responseWindowMs
          ) {
            click.gotResponse = true;
          }
        });
      }
    });
    this._performanceObserver.observe({ type: 'resource' });
    document.addEventListener('pointerdown', this._onPointerDown, true);
    document.addEventListener('click', this._onClick, true);
    document.addEventListener('input', this._onResponse, true);
    document.addEventListener('scroll', this._onScroll, true);
    window.addEventListener('error', this._onError);
    window.addEventListener('unhandledrejection', this._onUnhandledRejection);
  }

  protected override _onDisable(): void {
    this._mutationObserver?.disconnect();
    this._mutationObserver = undefined;
    this._performanceObserver?.disconnect();
    this._performanceObserver = undefined;
    document.removeEventListener('pointerdown', this._onPointerDown, true);
    document.removeEventListener('click', this._onClick, true);
    document.removeEventListener('input', this._onResponse, true);
    document.removeEventListener('scroll', this._onScroll, true);
    window.removeEventListener('error', this._onError);
    window.removeEventListener(
      'unhandledrejection',
      this._onUnhandledRejection,
    );
    if (this._burstTimeout) {
      clearTimeout(this._burstTimeout);
    }
    this._flushTimeouts.forEach((timeout) => {
      clearTimeout(timeout);
    });
    this._flushTimeouts.clear();
    this._burst = [];
    this._clicksAwaitingResponse = [];
    this._pointerDown = undefined;
  }

  private readonly _onPointerDown = (): void => {
    this._pointerDown = {
      time: performance.now(),
      selection: this._selectionText(),
    };
  };

  private readonly _onClick = (event: MouseEvent): void => {
    this._safeExecute('failed to record click', () => {
      const target = this._clickTarget(event);
      if (!target) {
        return;
      }
      const now = performance.now();
      const start = this._pointerDown?.time ?? now;
      const click: Click = {
        target,
        elementPath: this._elementPath(target),
        actionAttribute: this._actionAttribute(target),
        clientX: event.clientX,
        clientY: event.clientY,
        pageX: event.pageX,
        pageY: event.pageY,
        time: now,
        timestamp: Date.now(),
        gotResponse:
          this._lastResponseTime !== undefined &&
          this._lastResponseTime >= start,
        threwError: false,
        changedSelection:
          this._pointerDown !== undefined &&
          this._selectionText() !== this._pointerDown.selection,
        scrolled: false,
      };
      this._pointerDown = undefined;
      const previous = this._burst.at(-1);
      if (previous && !this._belongsToBurst(previous, click)) {
        this._flushBurst(this._thresholds.responseWindowMs);
      } else if (
        previous &&
        this._lastScrollTime !== undefined &&
        this._lastScrollTime >= previous.time
      ) {
        click.scrolled = true;
      }
      this._burst.push(click);
      this._pruneAwaitingResponse(now);
      this._clicksAwaitingResponse.push(click);
      if (this._burstTimeout) {
        clearTimeout(this._burstTimeout);
      }
      this._burstTimeout = setTimeout(
        () =>
          this._flushBurst(
            Math.max(
              0,
              this._thresholds.responseWindowMs -
                this._thresholds.burstMaxGapMs,
            ),
          ),
        this._thresholds.burstMaxGapMs,
      );
    });
  };

  private readonly _onResponse = (): void => this._markResponse();
  private readonly _onScroll = (): void => {
    this._lastScrollTime = performance.now();
    this._markResponse((click) => {
      click.scrolled = true;
    });
  };
  private readonly _onError = (): void => this._markError();
  private readonly _onUnhandledRejection = (): void => this._markError();

  private _markResponse(mark?: (click: Click) => void): void {
    const now = performance.now();
    this._lastResponseTime = now;
    this._pruneAwaitingResponse(now);
    this._clicksAwaitingResponse.forEach((click) => {
      click.gotResponse = true;
      mark?.(click);
    });
  }

  private _markError(): void {
    const click = this._burst.at(-1);
    if (click) {
      click.threwError = true;
    }
  }

  private _pruneAwaitingResponse(now: number): void {
    this._clicksAwaitingResponse = this._clicksAwaitingResponse.filter(
      (click) => now - click.time <= this._thresholds.responseWindowMs,
    );
  }

  private _flushBurst(delay: number): void {
    const clicks = this._burst;
    this._burst = [];
    if (this._burstTimeout) {
      clearTimeout(this._burstTimeout);
    }
    const timeout = setTimeout(() => {
      this._flushTimeouts.delete(timeout);
      this._detectSignals(clicks).forEach(
        ({ type, click, clickCount, durationMs }) => {
          this._safeExecute('failed to record user frustration', () => {
            this._emit(type, click, clickCount, durationMs);
          });
        },
      );
    }, delay);
    this._flushTimeouts.add(timeout);
  }

  private _detectSignals(burst: Click[]) {
    const signals: Array<{
      type: SignalType;
      click: Click;
      clickCount: number;
      durationMs: number;
    }> = [];
    const first = burst[0];
    const last = burst.at(-1);
    if (!first || !last) {
      return [];
    }
    const isRageClick =
      !burst.some((click) => click.changedSelection || click.scrolled) &&
      burst.some((click, index) => {
        const windowStart =
          burst[index - (this._thresholds.rageClickThreshold - 1)];
        return (
          windowStart !== undefined &&
          click.time - windowStart.time <= this._thresholds.burstMaxGapMs
        );
      });
    if (isRageClick) {
      signals.push({
        type: 'rage_click',
        click: first,
        clickCount: burst.length,
        durationMs: last.time - first.time,
      });
    }
    const selectsText = burst.some((click) => click.changedSelection);
    for (const click of burst) {
      if (click.threwError) {
        signals.push({
          type: 'error_click',
          click,
          clickCount: 1,
          durationMs: 0,
        });
      } else if (!isRageClick && !selectsText && this._isUnresponsive(click)) {
        signals.push({
          type: 'dead_click',
          click,
          clickCount: 1,
          durationMs: 0,
        });
      }
    }
    return signals;
  }

  private _emit(
    type: SignalType,
    click: Click,
    clickCount: number,
    durationMs: number,
  ): void {
    const eventName =
      type === 'rage_click'
        ? RAGE_CLICK_EVENT_NAME
        : type === 'dead_click'
          ? DEAD_CLICK_EVENT_NAME
          : ERROR_CLICK_EVENT_NAME;
    const attributes: Attributes = {
      [ATTR_TAG_NAME]: click.target.tagName,
      [ATTR_ELEMENT_PATH]: click.elementPath,
      [ATTR_CLICK_COUNT]: clickCount,
      [ATTR_PAGE_X]: click.pageX,
      [ATTR_PAGE_Y]: click.pageY,
    };
    if (click.actionAttribute) {
      attributes[ATTR_TAGS] = click.actionAttribute;
    }
    if (type === 'rage_click') {
      attributes[ATTR_DURATION_MS] = Math.round(durationMs);
    }
    const logRecord: LogRecord = {
      eventName,
      timestamp: click.timestamp,
      severityNumber: SeverityNumber.INFO,
      attributes,
    };
    this.logger.emit(logRecord);
  }

  private _resolveThresholds(): UserFrustrationThresholds {
    const thresholds = { ...DEFAULT_THRESHOLDS };
    for (const key of Object.keys(thresholds) as Array<
      keyof UserFrustrationThresholds
    >) {
      const value = this._config[key];
      if (value === undefined) {
        continue;
      }
      const valid =
        key === 'rageClickThreshold'
          ? Number.isInteger(value) && value >= 2
          : Number.isFinite(value) && value > 0;
      if (valid) {
        thresholds[key] = value;
      } else {
        this._diag.warn(
          `user-frustration ${key} is invalid; using ${thresholds[key]}`,
        );
      }
    }
    return thresholds;
  }

  private _belongsToBurst(last: Click, next: Click): boolean {
    return (
      last.target === next.target &&
      Math.hypot(next.clientX - last.clientX, next.clientY - last.clientY) <=
        this._thresholds.burstMaxRadiusPx &&
      next.time - last.time <= this._thresholds.burstMaxGapMs
    );
  }

  private _isUnresponsive(click: Click): boolean {
    if (click.gotResponse) {
      return false;
    }
    const target = click.target.closest('label')?.control ?? click.target;
    if (target.closest('a[href], [contenteditable]')) {
      return false;
    }
    if (target instanceof HTMLInputElement) {
      return RESPONSIVE_INPUT_TYPES.has(target.type);
    }
    return !(
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLCanvasElement
    );
  }

  private _clickTarget(event: MouseEvent): Element | undefined {
    const target = event.composedPath()[0] ?? event.target;
    return target instanceof Element ? target : undefined;
  }

  private _actionAttribute(
    target: Element,
  ): Record<string, string> | undefined {
    const attributeName =
      this._config.dataAttributeName ?? DEFAULT_DATA_ATTRIBUTE_NAME;
    let value: string | null = null;
    let element: Element | null = target;
    while (element) {
      if (element.matches(':disabled, [aria-disabled="true" i]')) {
        return undefined;
      }
      // A literal attribute lookup needs no selector escaping. Keep the
      // nearest match, but still check ancestors for a disabled control.
      value ??= element.getAttribute(attributeName);
      const root = element.getRootNode();
      element =
        element.parentElement ??
        (root instanceof ShadowRoot ? root.host : null);
    }
    if (!value) {
      return undefined;
    }
    // Use the same key format as user-action without collecting other attrs.
    return { [attributeName.replace(/^data-otel-/, '')]: value };
  }

  private _selectionText(): string {
    return window.getSelection()?.toString() ?? '';
  }

  private _elementPath(target: Element): string {
    const parts: string[] = [];
    let element: Element | null = target;
    let depth = 0;
    let crossedShadowRoot = false;
    while (element && depth < MAX_ELEMENT_PATH_DEPTH) {
      if (crossedShadowRoot) {
        parts.push('::shadow');
      }
      const root: Node = element.getRootNode();
      const shadowRoot: ShadowRoot | null =
        root instanceof ShadowRoot ? root : null;
      const parent: Element | ShadowRoot | null =
        element.parentElement ?? shadowRoot;
      const siblings = parent
        ? Array.from(parent.children).filter(
            (child) => child.tagName === element?.tagName,
          )
        : [];
      const position =
        siblings.length > 1
          ? `:nth-of-type(${siblings.indexOf(element) + 1})`
          : '';
      parts.push(`${element.tagName.toLowerCase()}${position}`);
      depth++;
      crossedShadowRoot = shadowRoot !== null && parent === shadowRoot;
      element =
        shadowRoot && crossedShadowRoot
          ? shadowRoot.host
          : element.parentElement;
    }
    let truncated = element !== null;
    const path = () => [...parts].reverse().join(' > ');
    while (
      parts.length > 1 &&
      (truncated ? TRUNCATED_PATH_PREFIX.length : 0) + path().length >
        MAX_ELEMENT_PATH_LENGTH
    ) {
      parts.pop();
      if (parts.at(-1) === '::shadow') {
        parts.pop();
      }
      truncated = true;
    }
    if (
      path().length + (truncated ? TRUNCATED_PATH_PREFIX.length : 0) >
      MAX_ELEMENT_PATH_LENGTH
    ) {
      parts[0] = `${parts[0]?.slice(0, MAX_ELEMENT_PATH_LENGTH - TRUNCATED_PATH_PREFIX.length - 3)}...`;
      truncated = true;
    }
    return `${truncated ? TRUNCATED_PATH_PREFIX : ''}${path()}`;
  }
}
