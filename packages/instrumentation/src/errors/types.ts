/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes } from '@opentelemetry/api';

/**
 * A thrown value or rejection reason with a string `message`, such as an
 * `Error`, an error from another realm, or a plain object. Only `message` is
 * checked, so `name` and `stack` can hold any value.
 */
export interface ErrorLike {
  message: string;
  name?: unknown;
  stack?: unknown;
}

/**
 * `error` is the thrown value or rejection reason itself when it is
 * `ErrorLike`, and a string otherwise.
 */
export type ApplyCustomAttributesFunction = (
  error: ErrorLike | string,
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
