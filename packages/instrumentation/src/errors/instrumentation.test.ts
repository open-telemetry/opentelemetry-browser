/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import {
  ATTR_CODE_COLUMN_NUMBER,
  ATTR_CODE_FILE_PATH,
  ATTR_CODE_LINE_NUMBER,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_EXCEPTION_STACKTRACE,
  ATTR_EXCEPTION_TYPE,
} from '@opentelemetry/semantic-conventions';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from 'vitest';
import { enableForTest, setupTestLogExporter } from '#utils/test';
import { ErrorsInstrumentation } from './instrumentation.ts';
import type { ApplyCustomAttributesFunction } from './types.ts';

const EXCEPTION_EVENT_NAME = 'exception';
const STRING_ERROR = 'Some error string.';

class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

// jsdom routes window 'error' events through its uncaught-exception reporter,
// which would surface to vitest's unhandled error reporter and fail the run.
// We dispatch a cancelable plain Event (the instrumentation reads
// `event.error`, falling back to `event.message`) and call preventDefault from
// a capture-phase listener to suppress the default reporting behavior.
const dispatchErrorEvent = (
  error?: unknown,
  message?: string,
  location?: Pick<ErrorEventInit, 'filename' | 'lineno' | 'colno'>,
) => {
  const event = new Event('error', { cancelable: true });
  if (error !== undefined) {
    Object.defineProperty(event, 'error', { value: error });
  }
  if (message !== undefined) {
    Object.defineProperty(event, 'message', { value: message });
  }
  for (const [key, value] of Object.entries(location ?? {})) {
    Object.defineProperty(event, key, { value });
  }
  const suppress = (e: Event) => e.preventDefault();
  window.addEventListener('error', suppress, { capture: true });
  try {
    window.dispatchEvent(event);
  } finally {
    window.removeEventListener('error', suppress, { capture: true });
  }
};

const dispatchUnhandledRejection = (reason?: unknown, message?: string) => {
  // jsdom does not implement the PromiseRejectionEvent constructor, so we
  // synthesize an event with the same shape the instrumentation listens for.
  // A real PromiseRejectionEvent always exposes a `reason` property, so we
  // always define it (even when null/undefined) to keep the instrumentation's
  // `'reason' in event` discriminant accurate.
  const event = new Event('unhandledrejection');
  Object.defineProperty(event, 'reason', { value: reason });
  // A real PromiseRejectionEvent has no `message`; the optional param lets a
  // test plant a stray one to prove the error-path fallback never leaks in.
  if (message !== undefined) {
    Object.defineProperty(event, 'message', { value: message });
  }
  window.dispatchEvent(event);
};

// The instrumentation does not expose its `_diag` or `logger` fields for
// testing, so reach the internals through a single typed accessor rather than
// casting in each test.
const internals = (inst: ErrorsInstrumentation | undefined) =>
  inst as unknown as {
    _diag: {
      debug: (...args: unknown[]) => void;
      error: (...args: unknown[]) => void;
    };
    logger: { emit: (record: unknown) => void };
  };

describe('ErrorsInstrumentation', () => {
  let inMemoryExporter: InMemoryLogRecordExporter;
  let instrumentation: ErrorsInstrumentation | undefined;

  beforeAll(() => {
    inMemoryExporter = setupTestLogExporter();
  });

  beforeEach(() => {
    inMemoryExporter.reset();
  });

  afterEach(() => {
    instrumentation?.disable();
    instrumentation = undefined;
    inMemoryExporter.reset();
    vi.restoreAllMocks();
  });

  const getErrorLogs = () =>
    inMemoryExporter
      .getFinishedLogRecords()
      .filter((log) => log.eventName === EXCEPTION_EVENT_NAME);

  describe('lifecycle', () => {
    it('should create an instance', () => {
      instrumentation = new ErrorsInstrumentation();
      expect(instrumentation).toBeInstanceOf(ErrorsInstrumentation);
    });

    it('should enable and disable without errors', () => {
      const subject = new ErrorsInstrumentation();
      instrumentation = subject;
      expect(() => {
        enableForTest(subject);
        subject.disable();
      }).not.toThrow();
    });

    it('should not emit after disable', () => {
      instrumentation = new ErrorsInstrumentation();
      enableForTest(instrumentation);
      instrumentation.disable();

      dispatchErrorEvent(new Error('after disable'));

      expect(getErrorLogs()).toHaveLength(0);
    });

    it('should not double-subscribe when enabling twice', () => {
      instrumentation = new ErrorsInstrumentation();
      const addSpy = vi.spyOn(window, 'addEventListener');

      enableForTest(instrumentation);
      instrumentation.enable();

      const errorCalls = addSpy.mock.calls.filter((c) => c[0] === 'error');
      const rejectionCalls = addSpy.mock.calls.filter(
        (c) => c[0] === 'unhandledrejection',
      );
      expect(errorCalls).toHaveLength(1);
      expect(rejectionCalls).toHaveLength(1);
    });
  });

  describe('error events', () => {
    beforeEach(() => {
      instrumentation = new ErrorsInstrumentation();
      enableForTest(instrumentation);
    });

    it('should emit an exception event when an Error is thrown', () => {
      dispatchErrorEvent(new ValidationError('Something happened!'));

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.eventName).toBe(EXCEPTION_EVENT_NAME);
    });

    it('should set semantic attributes for Error objects', () => {
      const stack =
        'Error: Something happened\n' +
        '    at baz (filename.js:10:15)\n' +
        '    at bar (filename.js:6:3)\n' +
        '    at foo (filename.js:2:3)';
      const error = new ValidationError('Something happened!');
      error.stack = stack;

      dispatchErrorEvent(error);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBe('ValidationError');
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        'Something happened!',
      );
      expect(logs[0]?.attributes[ATTR_EXCEPTION_STACKTRACE]).toBe(stack);
    });

    it('should handle a string error', () => {
      dispatchErrorEvent(STRING_ERROR);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(STRING_ERROR);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBeUndefined();
      expect(logs[0]?.attributes[ATTR_EXCEPTION_STACKTRACE]).toBeUndefined();
    });

    it('should preserve structural errors before the event message', () => {
      const error = {
        name: 'RemoteError',
        message: 'original',
        stack: 'trace',
      };
      dispatchErrorEvent(error, 'browser message');
      const attributes = getErrorLogs()[0]?.attributes;
      expect(attributes?.[ATTR_EXCEPTION_MESSAGE]).toBe('original');
      expect(attributes?.[ATTR_EXCEPTION_TYPE]).toBe('RemoteError');
      expect(attributes?.[ATTR_EXCEPTION_STACKTRACE]).toBe('trace');
    });

    const fixtureStack = 'Error: fixture\n    at test.js:1:1';
    it.each([
      [7, 42, {}],
      ['CustomError', 42, { [ATTR_EXCEPTION_TYPE]: 'CustomError' }],
      [7, fixtureStack, { [ATTR_EXCEPTION_STACKTRACE]: fixtureStack }],
      [undefined, undefined, {}],
      ['', '', { [ATTR_EXCEPTION_TYPE]: '', [ATTR_EXCEPTION_STACKTRACE]: '' }],
    ])(
      'should record only string attributes for name %j and stack %j',
      (name, stack, expected) => {
        const error = { message: 'fixture', name, stack };
        const attributes = { [ATTR_EXCEPTION_MESSAGE]: 'fixture', ...expected };

        dispatchErrorEvent(error);
        dispatchUnhandledRejection(error);

        expect(getErrorLogs().map((log) => log.attributes)).toStrictEqual([
          attributes,
          attributes,
        ]);
      },
    );

    it.each([
      ['foo', 'Uncaught foo', 'foo'],
      ['', 'Uncaught ', ''],
      [42, 'Uncaught 42', '42'],
      [false, 'Uncaught false', 'false'],
      [Symbol('failed'), 'browser message', 'Symbol(failed)'],
      [
        { toString: () => 'request failed' },
        'browser message',
        'request failed',
      ],
      [{ status: 500 }, 'Uncaught [object Object]', '[object Object]'],
    ])(
      'should prefer the thrown value %s over the event message',
      (error, eventMessage, message) => {
        dispatchErrorEvent(error, eventMessage);
        expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
          message,
        );
      },
    );

    it.each([
      ['an object without a prototype', Object.create(null)],
      [
        'an object with a throwing toString',
        {
          toString() {
            throw new Error('string failed');
          },
        },
      ],
    ])('should normalize %s for errors and rejections', (_, error) => {
      dispatchErrorEvent(error, 'browser message');
      expect(getErrorLogs()[0]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: '[object Object]',
      });
      dispatchUnhandledRejection(error);
      expect(getErrorLogs()[1]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: '[object Object]',
      });
    });

    it('should use the event message when both string conversions fail', () => {
      const error = {
        toString() {
          throw new Error('string failed');
        },
        get [Symbol.toStringTag]() {
          throw new Error('tag failed');
        },
      };
      dispatchErrorEvent(error, 'browser message');
      expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        'browser message',
      );
    });

    it('should normalize non-Error values without an event message', () => {
      dispatchErrorEvent(Symbol('failed'));
      expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        'Symbol(failed)',
      );
    });

    it('should not emit and should log a diag debug message when both error and message are missing', () => {
      const diagSpy = vi.spyOn(internals(instrumentation)._diag, 'debug');

      dispatchErrorEvent();

      expect(getErrorLogs()).toHaveLength(0);
      expect(diagSpy).toHaveBeenCalledWith(
        'ignored error event with no error and no message',
        undefined,
      );
    });

    it('should emit using event.message when event.error is missing', () => {
      // Cross-origin scripts deliver "Script error." with event.error null.
      dispatchErrorEvent(undefined, 'Script error.');

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.eventName).toBe(EXCEPTION_EVENT_NAME);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe('Script error.');
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBeUndefined();
      expect(logs[0]?.attributes[ATTR_EXCEPTION_STACKTRACE]).toBeUndefined();
    });

    it('should not emit and should log a diag debug message when event.message is an empty string', () => {
      const diagSpy = vi.spyOn(internals(instrumentation)._diag, 'debug');

      dispatchErrorEvent(undefined, '');

      expect(getErrorLogs()).toHaveLength(0);
      expect(diagSpy).toHaveBeenCalledWith(
        'ignored error event with no error and no message',
        undefined,
      );
    });

    it('should prefer event.error over event.message when both are present', () => {
      const error = new ValidationError('Real error');
      dispatchErrorEvent(error, 'Script error.');

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe('Real error');
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBe('ValidationError');
    });
  });

  describe('source location', () => {
    beforeEach(() => {
      instrumentation = new ErrorsInstrumentation();
      enableForTest(instrumentation);
    });

    it('should set code attributes from the error event location', () => {
      dispatchErrorEvent(new ValidationError('boom'), undefined, {
        filename: 'https://example.com/app.js',
        lineno: 12,
        colno: 34,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_CODE_FILE_PATH]).toBe(
        'https://example.com/app.js',
      );
      expect(logs[0]?.attributes[ATTR_CODE_LINE_NUMBER]).toBe(12);
      expect(logs[0]?.attributes[ATTR_CODE_COLUMN_NUMBER]).toBe(34);
    });

    it('should record the normalized message and location for a thrown number', () => {
      dispatchErrorEvent(42, 'Uncaught 42', {
        filename: 'https://example.com/app.js',
        lineno: 12,
        colno: 34,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes).toMatchObject({
        [ATTR_EXCEPTION_MESSAGE]: '42',
        [ATTR_CODE_FILE_PATH]: 'https://example.com/app.js',
        [ATTR_CODE_LINE_NUMBER]: 12,
        [ATTR_CODE_COLUMN_NUMBER]: 34,
      });
    });

    it('should omit code attributes for a muted cross-origin error', () => {
      // https://html.spec.whatwg.org/multipage/webappapis.html#report-an-exception
      dispatchErrorEvent(undefined, 'Script error.', {
        filename: '',
        lineno: 0,
        colno: 0,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_FILE_PATH);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_LINE_NUMBER);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_COLUMN_NUMBER);
    });

    it('should omit code attributes when the location is unknown', () => {
      // ErrorEvent defaults: empty filename and zero line/column.
      dispatchErrorEvent(new ValidationError('boom'), undefined, {
        filename: '',
        lineno: 0,
        colno: 0,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_FILE_PATH);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_LINE_NUMBER);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_COLUMN_NUMBER);
    });

    it('should set only the known parts of a partial location', () => {
      dispatchErrorEvent(new ValidationError('boom'), undefined, {
        filename: 'https://example.com/app.js',
        lineno: 7,
        colno: 0,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_CODE_FILE_PATH]).toBe(
        'https://example.com/app.js',
      );
      expect(logs[0]?.attributes[ATTR_CODE_LINE_NUMBER]).toBe(7);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_COLUMN_NUMBER);
    });

    it('should not set code attributes for unhandled rejections', () => {
      const error = new ValidationError('Rejected!');
      error.stack =
        'Error: Rejected!\n    at foo (https://example.com/app.js:2:3)';

      dispatchUnhandledRejection(error);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_FILE_PATH);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_LINE_NUMBER);
      expect(logs[0]?.attributes).not.toHaveProperty(ATTR_CODE_COLUMN_NUMBER);
    });
  });

  describe('unhandled rejection events', () => {
    beforeEach(() => {
      instrumentation = new ErrorsInstrumentation();
      enableForTest(instrumentation);
    });

    it('should emit an exception event when a promise is rejected with an Error', () => {
      const error = new ValidationError('Rejected!');
      dispatchUnhandledRejection(error);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBe('ValidationError');
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe('Rejected!');
    });

    it('should emit an exception event when a promise is rejected with a string', () => {
      dispatchUnhandledRejection(STRING_ERROR);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(STRING_ERROR);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBeUndefined();
    });

    it.each([
      [42, '42'],
      [1n, '1'],
      [{ value: 1n }, '[object Object]'],
      [{ name: 'request', status: 500 }, '[object Object]'],
      [{ stack: 'details' }, '[object Object]'],
      [false, 'false'],
      [{ status: 500 }, '[object Object]'],
      [{ status: 500, statusText: 'Server Error' }, '[object Object]'],
      [Symbol('failed'), 'Symbol(failed)'],
      [new Response(null, { status: 500 }), '[object Response]'],
    ])('should normalize rejection reason %s', (reason, message) => {
      dispatchUnhandledRejection(reason);
      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(message);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_STACKTRACE]).toBeUndefined();
    });

    it('should convert circular objects to strings', () => {
      const reason: { self?: unknown } = {};
      reason.self = reason;
      dispatchUnhandledRejection(reason);
      expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        '[object Object]',
      );
    });

    it('should not serialize rejection object fields', () => {
      const body = vi.fn(() => 'private response body'.repeat(10000));
      const reason = {
        token: 'private token',
        get body() {
          return body();
        },
      };

      dispatchUnhandledRejection(reason);

      expect(getErrorLogs()[0]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: '[object Object]',
      });
      expect(body).not.toHaveBeenCalled();
    });

    it('should not call toJSON on rejection objects', () => {
      const toJSON = vi.fn(() => ({ token: 'private token' }));
      dispatchUnhandledRejection({ toJSON });
      expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        '[object Object]',
      );
      expect(toJSON).not.toHaveBeenCalled();
    });

    it('should use a custom string representation without serializing fields', () => {
      dispatchUnhandledRejection({
        status: 500,
        token: 'private token',
        toString: () => 'request failed',
      });
      expect(getErrorLogs()[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        'request failed',
      );
    });

    it('should not emit and should log a diag debug message when the reason is null', () => {
      // A PromiseRejectionEvent has no message field to fall back to, so a
      // null reason is dropped rather than surfaced as the error path's
      // "Script error." fallback would be.
      const diagSpy = vi.spyOn(internals(instrumentation)._diag, 'debug');

      dispatchUnhandledRejection(null);

      expect(getErrorLogs()).toHaveLength(0);
      expect(diagSpy).toHaveBeenCalledWith(
        'ignored unhandledrejection event with no reason',
        null,
      );
    });

    it('should not fall back to event.message for rejections even when one is present', () => {
      // The `event.message` fallback is gated to error events via `!isRejection`.
      // A synthesized or polyfilled PromiseRejectionEvent could carry a stray
      // `message`; this proves it is never used as a rejection's exception
      // message, so the null reason is still dropped.
      const diagSpy = vi.spyOn(internals(instrumentation)._diag, 'debug');

      dispatchUnhandledRejection(null, 'Script error.');

      expect(getErrorLogs()).toHaveLength(0);
      expect(diagSpy).toHaveBeenCalledWith(
        'ignored unhandledrejection event with no reason',
        null,
      );
    });
  });

  describe('applyCustomAttributes', () => {
    it.each([
      [
        'error',
        (reason: unknown) =>
          dispatchErrorEvent(reason, 'Uncaught [object Object]'),
      ],
      ['unhandledrejection', dispatchUnhandledRejection],
    ])(
      'should pass the normalized and original values to the hook for %s',
      (_, dispatch) => {
        const reason = { status: 500 };
        const hook = vi.fn<ApplyCustomAttributesFunction>(() => ({}));
        instrumentation = new ErrorsInstrumentation({
          applyCustomAttributes: hook,
        });
        enableForTest(instrumentation);

        dispatch(reason);

        expect(hook).toHaveBeenCalledWith('[object Object]', reason);
        expect(hook.mock.calls[0]?.[1]).toBe(reason);
      },
    );

    it('should let the hook read original fields without recording the object', () => {
      const reason = { status: 503, token: 'private token' };
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: (_error, original) => {
          if (
            typeof original === 'object' &&
            original !== null &&
            'status' in original &&
            typeof original.status === 'number'
          ) {
            return { 'app.error.status': original.status };
          }
          return {};
        },
      });
      enableForTest(instrumentation);

      dispatchUnhandledRejection(reason);

      expect(getErrorLogs()[0]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: '[object Object]',
        'app.error.status': 503,
      });
    });

    it('should preserve the Error object in both hook arguments', () => {
      const error = new ValidationError('original error');
      const hook = vi.fn<ApplyCustomAttributesFunction>(() => ({}));
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: hook,
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(error);

      expect(hook).toHaveBeenCalledWith(error, error);
      expect(hook.mock.calls[0]?.[0]).toBe(error);
      expect(hook.mock.calls[0]?.[1]).toBe(error);
    });

    it('should pass an Error-like object with non-string name and stack to the hook', () => {
      const error = { message: 'fixture', name: 7, stack: 42 };
      const hook = vi.fn<ApplyCustomAttributesFunction>((error) => {
        if (typeof error === 'string') {
          return {};
        }
        expectTypeOf(error.name).toBeUnknown();
        return {
          'app.error.name':
            typeof error.name === 'string' ? error.name : 'unknown',
        };
      });
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: hook,
      });
      enableForTest(instrumentation);

      dispatchUnhandledRejection(error);

      expect(hook.mock.calls[0]?.[0]).toBe(error);
      expect(hook.mock.calls[0]?.[1]).toBe(error);
      expect(getErrorLogs()[0]?.attributes['app.error.name']).toBe('unknown');
    });

    it.each([null, undefined])(
      'should preserve the original %s on the event-message fallback path',
      (original) => {
        const hook = vi.fn<ApplyCustomAttributesFunction>(() => ({}));
        instrumentation = new ErrorsInstrumentation({
          applyCustomAttributes: hook,
        });
        enableForTest(instrumentation);

        dispatchErrorEvent(original, 'Script error.');

        expect(hook).toHaveBeenCalledWith('Script error.', original);
      },
    );

    it('should merge custom attributes for Error objects', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: (error) => ({
          'app.custom.exception':
            typeof error === 'string'
              ? error.toLocaleUpperCase()
              : error.message.toLocaleUpperCase(),
        }),
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(new ValidationError('Something happened!'));

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes['app.custom.exception']).toBe(
        'SOMETHING HAPPENED!',
      );
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBe('ValidationError');
    });

    it('should merge custom attributes for string errors', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: (error) => ({
          'app.custom.exception':
            typeof error === 'string'
              ? error.toLocaleUpperCase()
              : error.message.toLocaleUpperCase(),
        }),
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(STRING_ERROR);

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(STRING_ERROR);
      expect(logs[0]?.attributes['app.custom.exception']).toBe(
        STRING_ERROR.toLocaleUpperCase(),
      );
    });

    it('should merge custom attributes on the event.message fallback path', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: (error) => ({
          'app.custom.exception':
            typeof error === 'string'
              ? error.toLocaleUpperCase()
              : error.message.toLocaleUpperCase(),
        }),
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(undefined, 'Script error.');

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe('Script error.');
      expect(logs[0]?.attributes['app.custom.exception']).toBe('SCRIPT ERROR.');
    });

    it('should let custom attributes override the message on the fallback path', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: () => ({
          [ATTR_EXCEPTION_MESSAGE]: 'overridden',
        }),
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(undefined, 'Script error.');

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe('overridden');
    });

    it('should let custom attributes override the code attributes', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: () => ({
          [ATTR_CODE_FILE_PATH]: 'src/app.ts',
        }),
      });
      enableForTest(instrumentation);

      dispatchErrorEvent(new ValidationError('boom'), undefined, {
        filename: 'https://example.com/app.min.js',
        lineno: 1,
        colno: 5000,
      });

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_CODE_FILE_PATH]).toBe('src/app.ts');
      expect(logs[0]?.attributes[ATTR_CODE_LINE_NUMBER]).toBe(1);
      expect(logs[0]?.attributes[ATTR_CODE_COLUMN_NUMBER]).toBe(5000);
    });

    it('should still emit standard attributes when the hook throws', () => {
      instrumentation = new ErrorsInstrumentation({
        applyCustomAttributes: () => {
          throw new Error('hook boom');
        },
      });
      enableForTest(instrumentation);

      expect(() =>
        dispatchErrorEvent(new ValidationError('Something happened!')),
      ).not.toThrow();

      const logs = getErrorLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0]?.attributes[ATTR_EXCEPTION_TYPE]).toBe('ValidationError');
      expect(logs[0]?.attributes[ATTR_EXCEPTION_MESSAGE]).toBe(
        'Something happened!',
      );
    });
  });

  describe('failure containment', () => {
    beforeEach(() => {
      instrumentation = new ErrorsInstrumentation();
      enableForTest(instrumentation);
    });

    it('should contain a throwing LogRecordProcessor and surface it via diag', () => {
      const accessor = internals(instrumentation);
      const diagSpy = vi.spyOn(accessor._diag, 'error');
      const emitSpy = vi
        .spyOn(accessor.logger, 'emit')
        .mockImplementation(() => {
          throw new Error('processor exploded');
        });

      try {
        // A throw escaping the listener would re-trigger 'error' and loop.
        expect(() =>
          dispatchErrorEvent(new ValidationError('boom')),
        ).not.toThrow();

        // Exactly once: the contained throw did not re-enter the listener.
        expect(emitSpy).toHaveBeenCalledTimes(1);
        expect(diagSpy).toHaveBeenCalledWith(
          'failed to record exception',
          expect.any(Error),
        );
      } finally {
        emitSpy.mockRestore();
        diagSpy.mockRestore();
      }
    });

    it('should record a fallback message for a value that cannot be converted to a string', () => {
      const reason = {
        toString() {
          throw new Error('string failed');
        },
        get [Symbol.toStringTag]() {
          throw new Error('tag failed');
        },
      };
      expect(() =>
        dispatchUnhandledRejection(reason, 'stray browser message'),
      ).not.toThrow();
      expect(getErrorLogs()[0]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: 'Unknown error',
      });
    });

    it('should record a fallback message for a revoked Proxy', () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      expect(() => dispatchUnhandledRejection(proxy)).not.toThrow();
      expect(getErrorLogs()[0]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: 'Unknown error',
      });
      dispatchErrorEvent(proxy, 'browser message');
      expect(getErrorLogs()[1]?.attributes).toEqual({
        [ATTR_EXCEPTION_MESSAGE]: 'browser message',
      });
    });

    it('should contain a rejection reason that throws while its properties are read', () => {
      const diagSpy = vi.spyOn(internals(instrumentation)._diag, 'error');

      // A promise can reject with any value. This one throws while its `stack`
      // is read, exercising the extraction path before emit is ever reached.
      const hostileReason = { message: 'boom' } as Error;
      Object.defineProperty(hostileReason, 'stack', {
        get() {
          throw new Error('stack getter exploded');
        },
      });

      try {
        expect(() => dispatchUnhandledRejection(hostileReason)).not.toThrow();

        expect(getErrorLogs()).toHaveLength(0);
        expect(diagSpy).toHaveBeenCalledWith(
          'failed to record exception',
          expect.any(Error),
        );
      } finally {
        diagSpy.mockRestore();
      }
    });
  });
});
