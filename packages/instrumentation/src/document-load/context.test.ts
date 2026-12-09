/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { TraceFlags, trace } from '@opentelemetry/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearDocumentLoadContext,
  getDocumentLoadContext,
  setDocumentLoadContext,
} from './context.ts';

function makeSpan(traceId: string, spanId: string) {
  return trace.wrapSpanContext({
    traceId,
    spanId,
    traceFlags: TraceFlags.SAMPLED,
    isRemote: false,
  });
}

function makeEntry(
  url: string,
  fetchStart: number,
  responseEnd: number,
): PerformanceResourceTiming {
  return { name: url, fetchStart, responseEnd } as PerformanceResourceTiming;
}

function traceIdOf(ctx: ReturnType<typeof getDocumentLoadContext>) {
  return ctx && trace.getSpan(ctx)?.spanContext().traceId;
}

describe('document load context', () => {
  const LOAD_TRACE = 'd'.repeat(32);

  beforeEach(() => {
    setDocumentLoadContext(makeSpan(LOAD_TRACE, 'd'.repeat(16)), {
      startPerfNow: 10,
      endPerfNow: 500,
    });
  });

  afterEach(() => {
    clearDocumentLoadContext();
  });

  it('returns the document load context for a resource inside the interval', () => {
    const entry = makeEntry('https://example.com/app.js', 20, 300);
    expect(traceIdOf(getDocumentLoadContext(entry))).toBe(LOAD_TRACE);
  });

  it('includes the interval boundaries', () => {
    const entry = makeEntry('https://example.com/app.js', 10, 500);
    expect(traceIdOf(getDocumentLoadContext(entry))).toBe(LOAD_TRACE);
  });

  it('returns undefined for a resource that finishes after the interval', () => {
    const entry = makeEntry('https://example.com/app.js', 400, 600);
    expect(getDocumentLoadContext(entry)).toBeUndefined();
  });

  it('returns undefined for a resource that starts before the interval', () => {
    const entry = makeEntry('https://example.com/app.js', 5, 300);
    expect(getDocumentLoadContext(entry)).toBeUndefined();
  });

  it('returns undefined for non-finite entry timestamps', () => {
    expect(
      getDocumentLoadContext(
        makeEntry('https://example.com/app.js', Number.NaN, 300),
      ),
    ).toBeUndefined();
    expect(
      getDocumentLoadContext(
        makeEntry('https://example.com/app.js', 20, Number.NaN),
      ),
    ).toBeUndefined();
  });

  it('replaces the interval when set again', () => {
    setDocumentLoadContext(makeSpan(LOAD_TRACE, 'd'.repeat(16)), {
      startPerfNow: 10,
      endPerfNow: 900,
    });
    const entry = makeEntry('https://example.com/app.js', 400, 600);
    expect(traceIdOf(getDocumentLoadContext(entry))).toBe(LOAD_TRACE);
  });

  it('exposes the context without an entry and clears it', () => {
    expect(traceIdOf(getDocumentLoadContext())).toBe(LOAD_TRACE);
    clearDocumentLoadContext();
    expect(getDocumentLoadContext()).toBeUndefined();
    expect(
      getDocumentLoadContext(makeEntry('https://example.com/app.js', 20, 300)),
    ).toBeUndefined();
  });
});
