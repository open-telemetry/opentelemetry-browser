/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes } from '@opentelemetry/api';

/**
 * `error` is the thrown value or rejection reason itself when it has a string
 * `message`, such as an `Error`, an error from another realm, or a plain
 * object. Only `message` is checked, so `name` and `stack` can hold any value.
 * Any other value is passed as a string.
 */
export type ApplyCustomAttributesFunction = (
  error: { message: string; name?: unknown; stack?: unknown } | string,
  originalError: unknown,
) => Attributes;

/**
 * ErrorsInstrumentation Configuration
 */
export interface ErrorsInstrumentationConfig {
  /**
   * Optional callback invoked with the normalized error and the original thrown
   * value or rejection reason.
   * Returned attributes are merged onto the emitted log record (after the
   * standard `exception.*` attributes, so they may override them).
   */
  applyCustomAttributes?: ApplyCustomAttributesFunction;
}
