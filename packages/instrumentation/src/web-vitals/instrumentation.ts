/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes, LogRecord } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import type {
  CLSMetricWithAttribution,
  INPMetricWithAttribution,
  MetricWithAttribution,
} from 'web-vitals/attribution';
import { onCLS, onFCP, onINP, onLCP, onTTFB } from 'web-vitals/attribution';
import { defaultSanitizeUrl, sanitizeScriptUrls } from '#utils';
import { version } from '../../package.json' with { type: 'json' };
import {
  ATTR_WEB_VITAL_DELTA,
  ATTR_WEB_VITAL_ID,
  ATTR_WEB_VITAL_INP_INPUT_DELAY,
  ATTR_WEB_VITAL_INP_INTERACTION_TARGET,
  ATTR_WEB_VITAL_INP_INTERACTION_TYPE,
  ATTR_WEB_VITAL_INP_LOAD_STATE,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_DURATION,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INTERSECTING_DURATION,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SOURCE_FUNCTION_NAME,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SOURCE_URL,
  ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SUBPART,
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
import type { WebVitalsInstrumentationConfig } from './types.ts';

/**
 * Instrumentation for Core Web Vitals using the `web-vitals` library.
 * https://github.com/GoogleChrome/web-vitals
 *
 * Note: The `web-vitals` library does not support removing listeners once
 * registered. Calling `disable()` will stop emitting logs, but the underlying
 * listeners remain active. Calling `enable()` again will resume emission.
 */
export class WebVitalsInstrumentation extends InstrumentationBase<WebVitalsInstrumentationConfig> {
  private _hasSubscribed = false;
  private _hasWarnedApplyCustomLogRecordData = false;
  private _softNavsActive = false;

  constructor(config: WebVitalsInstrumentationConfig = {}) {
    super('@opentelemetry/browser-instrumentation/web-vitals', version, config);
  }

  // Subscribes on the first enable, not in `_init()`: the library reports some
  // metrics only once, so a subscription made while nothing is emitted loses them.
  protected override _onEnable(): void {
    if (this._hasSubscribed) {
      return;
    }
    this._diag.debug('Subscribing listeners');
    const { reportAllChanges, reportSoftNavs } = this._config;
    this._softNavsActive = (reportSoftNavs ?? false) && isSoftNavSupported();
    const opts = {
      reportAllChanges: reportAllChanges ?? false,
      reportSoftNavs: reportSoftNavs ?? false,
    };
    // web-vitals reports a placeholder TTFB of 0 for each soft navigation,
    // which would pull TTFB aggregates down.
    const ttfbOpts = { ...opts, reportSoftNavs: false };
    // CLS is only supported in Chromium. See:
    // https://github.com/GoogleChrome/web-vitals?tab=readme-ov-file#browser-support
    const subscribers = [
      ['CLS', onCLS],
      ['INP', onINP],
      ['LCP', onLCP],
      ['FCP', onFCP],
      ['TTFB', onTTFB],
    ] as const;
    for (const [name, subscribe] of subscribers) {
      // Not retried: web-vitals cannot unsubscribe, so a retry would double
      // the metrics that did subscribe.
      try {
        subscribe(
          (metric: MetricWithAttribution) => this._emitWebVital(metric),
          name === 'TTFB' ? ttfbOpts : opts,
        );
      } catch (err) {
        this._diag.warn(`could not subscribe to ${name}`, this._toError(err));
      }
    }
    this._hasSubscribed = true;
  }

  /**
   * Gets the timestamp for a metric based on attribution timing.
   * Returns undefined to let OTel use the current time for metrics without
   * specific timing information.
   */
  private _getTimestampForMetric(
    metric: MetricWithAttribution,
  ): number | undefined {
    if (metric.name === 'CLS') {
      const { attribution } = metric as CLSMetricWithAttribution;
      if (attribution.largestShiftTime !== undefined) {
        return attribution.largestShiftTime;
      }
      return undefined;
    }
    if (metric.name === 'INP') {
      const { attribution } = metric as INPMetricWithAttribution;
      // A soft navigation or bfcache restore with only fast interactions reports a
      // placeholder INP with no interaction, so time it at that navigation's start.
      return (
        attribution.interactionTime ?? (metric.navigationStartTime || undefined)
      );
    }
    // Durations are relative to restore time or prerender activation.
    const navigationEntry = metric.attribution.navigationEntry;
    const activationStart =
      navigationEntry && 'activationStart' in navigationEntry
        ? // Not in every browser, so checked with `in` first.
          // eslint-disable-next-line baseline-js/use-baseline
          navigationEntry.activationStart
        : 0;
    return (metric.navigationStartTime || activationStart || 0) + metric.value;
  }

  private _getINPAttributionAttributes(
    attribution: INPMetricWithAttribution['attribution'],
  ): Attributes {
    const attributes: Attributes = {
      [ATTR_WEB_VITAL_INP_INPUT_DELAY]: attribution.inputDelay,
      [ATTR_WEB_VITAL_INP_PROCESSING_DURATION]: attribution.processingDuration,
      [ATTR_WEB_VITAL_INP_PRESENTATION_DELAY]: attribution.presentationDelay,
      [ATTR_WEB_VITAL_INP_LOAD_STATE]: attribution.loadState,
    };

    if (attribution.interactionTarget !== undefined) {
      attributes[ATTR_WEB_VITAL_INP_INTERACTION_TARGET] =
        attribution.interactionTarget;
    }
    if (attribution.interactionType !== undefined) {
      attributes[ATTR_WEB_VITAL_INP_INTERACTION_TYPE] =
        attribution.interactionType;
    }
    if (attribution.nextPaintTime !== undefined) {
      attributes[ATTR_WEB_VITAL_INP_NEXT_PAINT_TIME] =
        attribution.nextPaintTime;
    }

    const longestScript = attribution.longestScript;
    if (longestScript) {
      // web-vitals supplies this entry only when LoAF is supported.
      const { invoker, sourceURL } = sanitizeScriptUrls(
        longestScript.entry,
        this._config.sanitizeUrl ?? defaultSanitizeUrl,
      );
      Object.assign(attributes, {
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INVOKER]: invoker,
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SOURCE_URL]: sourceURL,
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SOURCE_FUNCTION_NAME]:
          longestScript.entry.sourceFunctionName,
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_DURATION]:
          longestScript.entry.duration,
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_SUBPART]: longestScript.subpart,
        [ATTR_WEB_VITAL_INP_LONGEST_SCRIPT_INTERSECTING_DURATION]:
          longestScript.intersectingDuration,
      });
    }

    return attributes;
  }

  private _getINPAttributionBody(
    attribution: INPMetricWithAttribution['attribution'],
  ): string {
    const sanitizeUrl = this._config.sanitizeUrl ?? defaultSanitizeUrl;
    // Native performance entries expose their JSON fields through toJSON().
    const sanitizeScript = (script: PerformanceScriptTiming) => ({
      ...(script.toJSON?.() ?? script),
      ...sanitizeScriptUrls(script, sanitizeUrl),
    });
    const { longestScript, longAnimationFrameEntries } = attribution;

    return JSON.stringify({
      ...attribution,
      longAnimationFrameEntries: longAnimationFrameEntries.map((frame) => ({
        ...(frame.toJSON?.() ?? frame),
        scripts: frame.scripts.map(sanitizeScript),
      })),
      ...(longestScript && {
        longestScript: {
          ...longestScript,
          entry: sanitizeScript(longestScript.entry),
        },
      }),
    });
  }

  private _emitWebVital(metric: MetricWithAttribution): void {
    if (!this.isEnabled()) {
      return;
    }
    // A throw here would surface from the library's observer as a page error.
    this._safeExecute('failed to record a web vital', () =>
      this._recordWebVital(metric),
    );
  }

  private _recordWebVital(metric: MetricWithAttribution): void {
    const attributes: Attributes = {
      [ATTR_WEB_VITAL_NAME]: metric.name.toLowerCase(),
      [ATTR_WEB_VITAL_VALUE]: metric.value,
      // `delta` equals `value` on the first emission; subsequent emissions report only the change
      [ATTR_WEB_VITAL_DELTA]: metric.delta,
      [ATTR_WEB_VITAL_RATING]: metric.rating,
      [ATTR_WEB_VITAL_ID]: metric.id,
      [ATTR_WEB_VITAL_NAVIGATION_TYPE]: metric.navigationType,
    };
    // web-vitals uses 0 when the browser exposes no navigation id.
    if (metric.navigationId) {
      attributes[ATTR_WEB_VITAL_NAVIGATION_ID] = metric.navigationId;
    }
    const { applyCustomLogRecordData, includeRawAttribution, sanitizeUrl } =
      this._config;
    // web-vitals sets the landing URL when soft navs are off or unsupported, so
    // the URL would not identify the route. The current URL is not reliable either,
    // because a metric can be reported after the route changed.
    if (this._softNavsActive && metric.navigationURL !== undefined) {
      attributes[ATTR_WEB_VITAL_NAVIGATION_URL] = sanitizeUrl
        ? sanitizeUrl(metric.navigationURL)
        : metric.navigationURL;
    }

    // The metric name is uppercase, while the web vital name attribute is lowercase.
    if (this._config.includeAttribution && metric.name === 'INP') {
      Object.assign(
        attributes,
        this._getINPAttributionAttributes(metric.attribution),
      );
    }

    const timestamp = this._getTimestampForMetric(metric);

    const logRecord: LogRecord = {
      eventName: WEB_VITAL_EVENT_NAME,
      severityNumber: SeverityNumber.INFO,
      attributes,
      ...(includeRawAttribution
        ? {
            body:
              metric.name === 'INP'
                ? this._getINPAttributionBody(metric.attribution)
                : JSON.stringify(metric.attribution),
          }
        : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    };

    if (applyCustomLogRecordData) {
      if (!this._hasWarnedApplyCustomLogRecordData) {
        this._hasWarnedApplyCustomLogRecordData = true;
        this._diag.warn(
          'applyCustomLogRecordData is deprecated. Use a custom LogRecordProcessor registered with LoggerProvider instead.',
        );
      }
      this._safeExecute('applyCustomLogRecordData hook failed', () =>
        applyCustomLogRecordData(logRecord),
      );
    }

    this.logger.emit(logRecord);
  }
}

// Same checks as web-vitals' internal `checkSoftNavsEnabled`, which it does not export.
const isSoftNavSupported = (): boolean =>
  PerformanceObserver.supportedEntryTypes.includes('soft-navigation') &&
  typeof globalThis.PerformanceSoftNavigation?.prototype
    ?.getLargestInteractionContentfulPaint === 'function';
