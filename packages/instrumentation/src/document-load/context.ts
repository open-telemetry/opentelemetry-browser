/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Context, Span } from '@opentelemetry/api';
import { ROOT_CONTEXT, trace } from '@opentelemetry/api';

/** The document load interval, in `performance.now()` time. */
export interface DocumentLoadData {
  startPerfNow: number;
  endPerfNow: number;
}

let _documentLoad: (DocumentLoadData & { ctx: Context }) | undefined;

/**
 * Store the document load span and its interval. Calling it again replaces the
 * previous one so every resource that loaded with the document can share it.
 */
export function setDocumentLoadContext(
  span: Span,
  data: DocumentLoadData,
): void {
  _documentLoad = {
    ...data,
    ctx: trace.setSpan(ROOT_CONTEXT, span),
  };
}

export function clearDocumentLoadContext(): void {
  _documentLoad = undefined;
}

/**
 * Returns the stored document load span context. When an entry is provided,
 * returns it only if the entry ran inside the document load interval.
 */
export function getDocumentLoadContext(
  entry?: PerformanceResourceTiming,
): Context | undefined {
  const load = _documentLoad;
  if (!load) {
    return undefined;
  }
  if (!entry) {
    return load.ctx;
  }
  return entry.fetchStart >= load.startPerfNow &&
    entry.responseEnd <= load.endPerfNow
    ? load.ctx
    : undefined;
}
