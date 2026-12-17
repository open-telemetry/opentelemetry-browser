/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Span } from '@opentelemetry/api';

/**
 * Interface used to provide information to finish span on fetch response.
 * `status` is omitted when no HTTP response was ever received (e.g. a
 * network error), per
 * https://github.com/open-telemetry/semantic-conventions/blob/main/docs/http/http-spans.md#status
 */
export interface FetchResponse {
  status?: number;
  /**
   * Error identifier used as `error.type` (e.g. the exception's `name`).
   * Not the HTTP status reason phrase. Also forces the span into an error
   * state even if `status` is a non-error code.
   */
  error?: string;
  /** Whether the request was intentionally cancelled by the caller (e.g. via AbortController). */
  aborted?: boolean;
}

/**
 * Interface used to provide information to finish span on fetch error.
 * When `fetch()` itself rejects, `applyCustomAttributesOnSpan` receives the
 * rejection value rather than an object built by the instrumentation.
 */
export interface FetchError {
  status?: number;
  message: string;
  /** The error's exception type (e.g. `TypeError`, `AbortError`), if available. */
  name?: string;
  /**
   * The original rejection value, following `Error.cause` semantics: the error
   * that caused this one. Set when reading the response body fails.
   */
  cause?: unknown;
}

export type FetchCustomAttributeFunction = (
  span: Span,
  request: Request | RequestInit,
  result: Response | FetchError,
) => void;

export type FetchRequestHookFunction = (
  span: Span,
  request: Request | RequestInit,
) => void;

export interface FetchInstrumentationConfig {
  /** urls which should include trace headers when origin doesn't match */
  propagateTraceHeaderCorsUrls?: Array<string | RegExp>;
  /**
   * URLs that partially match any regex in ignoreUrls will not be traced.
   * In addition, URLs that are _exact matches_ of strings in ignoreUrls will
   * also not be traced.
   */
  ignoreUrls?: Array<string | RegExp>;
  /** Function for adding custom attributes on the span */
  applyCustomAttributesOnSpan?: FetchCustomAttributeFunction;
  /** Function for adding custom attributes or headers before the request is handled */
  requestHook?: FetchRequestHookFunction;
  /**
   * Replaces the default known HTTP methods. Matched case-insensitively; the
   * matching entry is recorded, so use uppercase.
   */
  knownMethods?: readonly string[];
  /** Measure outgoing request size */
  measureRequestSize?: boolean;
  /** Custom function to sanitize URLs before adding to log records. */
  sanitizeUrl?: (url: string) => string;
}
