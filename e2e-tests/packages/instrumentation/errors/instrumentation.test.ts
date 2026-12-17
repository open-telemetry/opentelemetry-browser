/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { ErrorsInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { collector } from '../../../utils/test-collector.ts';
import type { TestSdkHandle } from '../../../utils/test-otel-setup.ts';
import { testSdkSetup } from '../../../utils/test-otel-setup.ts';

// Dispatch a synthetic error event without actually crashing the browser page.
// We suppress the default reporting behavior with a capture-phase listener that
// calls preventDefault() so Playwright does not treat it as a test failure.
const dispatchErrorEvent = (error: Error | string) => {
  const event = new Event('error', { cancelable: true });
  Object.defineProperty(event, 'error', { value: error });
  const suppress = (e: Event) => e.preventDefault();
  window.addEventListener('error', suppress, { capture: true });
  try {
    window.dispatchEvent(event);
  } finally {
    window.removeEventListener('error', suppress, { capture: true });
  }
};

const dispatchUnhandledRejection = (reason: Error | string) => {
  const event = new PromiseRejectionEvent('unhandledrejection', {
    promise: Promise.resolve(),
    reason,
    cancelable: true,
  });
  window.dispatchEvent(event);
};

describe('ErrorsInstrumentation', () => {
  let result: TestSdkHandle;

  afterEach(async () => {
    await result.shutdown();
  });

  it('emits a log record with exception attributes when an Error is thrown', async () => {
    result = testSdkSetup([new ErrorsInstrumentation()]);

    const error = new TypeError('Something went wrong');
    dispatchErrorEvent(error);

    await vi.waitFor(
      () => {
        const logs = collector.getLogs();
        expect(logs).toHaveLength(1);
        const log = logs[0];
        expect(log).toBeDefined();
        if (!log) {
          throw new Error('Log record is undefined');
        }

        const attr = (key: string) =>
          log.attributes.find((a) => a.key === key)?.value;

        expect(log.severityNumber).toBe(17); // SeverityNumber.ERROR
        expect(attr('exception.type')).toEqual({ stringValue: 'TypeError' });
        expect(attr('exception.message')).toEqual({
          stringValue: 'Something went wrong',
        });
        expect(attr('exception.stacktrace')).toBeDefined();
      },
      { timeout: 2000 },
    );
  });

  it('emits a log record with only exception.message when the error is a string', async () => {
    result = testSdkSetup([new ErrorsInstrumentation()]);

    dispatchErrorEvent('plain string error');

    await vi.waitFor(
      () => {
        const logs = collector.getLogs();
        expect(logs).toHaveLength(1);
        const log = logs[0];
        expect(log).toBeDefined();
        if (!log) {
          throw new Error('Log record is undefined');
        }

        const attr = (key: string) =>
          log.attributes.find((a) => a.key === key)?.value;

        expect(attr('exception.message')).toEqual({
          stringValue: 'plain string error',
        });
        expect(attr('exception.type')).toBeUndefined();
        expect(attr('exception.stacktrace')).toBeUndefined();
      },
      { timeout: 2000 },
    );
  });

  it('emits a log record when a promise is rejected with an Error', async () => {
    result = testSdkSetup([new ErrorsInstrumentation()]);

    dispatchUnhandledRejection(new RangeError('Out of bounds'));

    await vi.waitFor(
      () => {
        const logs = collector.getLogs();
        expect(logs).toHaveLength(1);
        const log = logs[0];
        expect(log).toBeDefined();
        if (!log) {
          throw new Error('Log record is undefined');
        }

        const attr = (key: string) =>
          log.attributes.find((a) => a.key === key)?.value;

        expect(attr('exception.type')).toEqual({ stringValue: 'RangeError' });
        expect(attr('exception.message')).toEqual({
          stringValue: 'Out of bounds',
        });
      },
      { timeout: 2000 },
    );
  });

  it('merges custom attributes from applyCustomAttributes', async () => {
    result = testSdkSetup([
      new ErrorsInstrumentation({
        applyCustomAttributes: (error) => ({
          'app.error.handled': false,
          'app.error.source': error instanceof Error ? error.name : 'string',
        }),
      }),
    ]);

    dispatchErrorEvent(new Error('Custom attr test'));

    await vi.waitFor(
      () => {
        const logs = collector.getLogs();
        expect(logs).toHaveLength(1);
        const log = logs[0];
        expect(log).toBeDefined();
        if (!log) {
          throw new Error('Log record is undefined');
        }

        const attr = (key: string) =>
          log.attributes.find((a) => a.key === key)?.value;

        expect(attr('exception.type')).toEqual({ stringValue: 'Error' });
        expect(attr('app.error.handled')).toEqual({ boolValue: false });
        expect(attr('app.error.source')).toEqual({ stringValue: 'Error' });
      },
      { timeout: 2000 },
    );
  });

  it('emits code location attributes populated by the browser for a real uncaught error', async () => {
    result = testSdkSetup([new ErrorsInstrumentation()]);

    let browserLocation:
      | { filename: string; lineno: number; colno: number }
      | undefined;
    const suppress = (e: ErrorEvent) => {
      browserLocation = {
        filename: e.filename,
        lineno: e.lineno,
        colno: e.colno,
      };
      e.preventDefault();
    };
    window.addEventListener('error', suppress, { capture: true });

    try {
      setTimeout(() => {
        throw new Error('Real uncaught error');
      }, 0);

      await vi.waitFor(
        () => {
          expect(browserLocation).toBeDefined();
          expect(browserLocation?.filename).toContain(
            'instrumentation.test.ts',
          );
          expect(browserLocation?.lineno).toBeGreaterThan(0);
          expect(browserLocation?.colno).toBeGreaterThan(0);

          const logs = collector.getLogs();
          expect(logs).toHaveLength(1);
          const log = logs[0];
          expect(log).toBeDefined();
          if (!log || !browserLocation) {
            throw new Error('Log record is undefined');
          }

          const attr = (key: string) =>
            log.attributes.find((a) => a.key === key)?.value;

          expect(attr('exception.type')).toEqual({ stringValue: 'Error' });
          expect(attr('exception.message')).toEqual({
            stringValue: 'Real uncaught error',
          });
          expect(attr('code.file.path')).toEqual({
            stringValue: browserLocation.filename,
          });
          expect(attr('code.line.number')).toEqual({
            intValue: browserLocation.lineno,
          });
          expect(attr('code.column.number')).toEqual({
            intValue: browserLocation.colno,
          });
        },
        { timeout: 2000 },
      );
    } finally {
      window.removeEventListener('error', suppress, { capture: true });
    }
  });
});
