/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/** Configuration for {@link UserFrustrationInstrumentation}. */
export interface UserFrustrationInstrumentationConfig {
  /**
   * Attribute whose value identifies a user action. Its value is captured, but
   * no other element attributes, ids, classes, or text are collected.
   *
   * @defaultValue `data-otel-user-action`
   */
  dataAttributeName?: string;
  /** Maximum time between clicks in a rage-click burst. @defaultValue 1000 */
  burstMaxGapMs?: number;
  /** Maximum distance between clicks in a rage-click burst. @defaultValue 100 */
  burstMaxRadiusPx?: number;
  /** Number of clicks in a burst required for a rage click. @defaultValue 3 */
  rageClickThreshold?: number;
  /** Time in which page activity is credited as a click response. @defaultValue 500 */
  responseWindowMs?: number;
  /** Time in which an error is attributed to a click. @defaultValue 500 */
  errorWindowMs?: number;
}

export interface UserFrustrationThresholds {
  burstMaxGapMs: number;
  burstMaxRadiusPx: number;
  rageClickThreshold: number;
  responseWindowMs: number;
  errorWindowMs: number;
}
