/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes, LogRecord } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api';
import { InstrumentationBase } from '@opentelemetry/browser-api';
import {
  ATTR_CODE_COLUMN_NUMBER,
  ATTR_CODE_FILE_PATH,
  ATTR_CODE_LINE_NUMBER,
  ATTR_EXCEPTION_MESSAGE,
  ATTR_EXCEPTION_STACKTRACE,
  ATTR_EXCEPTION_TYPE,
} from '@opentelemetry/semantic-conventions';
import { version } from '../../package.json' with { type: 'json' };
import type { ErrorLike, ErrorsInstrumentationConfig } from './types.ts';

const EXCEPTION_EVENT_NAME = 'exception';
const UNKNOWN_ERROR_MESSAGE = 'Unknown error';

export class ErrorsInstrumentation extends InstrumentationBase<ErrorsInstrumentationConfig> {
  private _onErrorHandler:
    | ((event: ErrorEvent | PromiseRejectionEvent) => void)
    | undefined;

  constructor(config: ErrorsInstrumentationConfig = {}) {
    super('@opentelemetry/browser-instrumentation/errors', version, config);
  }

  protected override _onEnable(): void {
    this._onErrorHandler = (event) => this._onError(event);
    window.addEventListener('error', this._onErrorHandler);
    window.addEventListener('unhandledrejection', this._onErrorHandler);
  }

  protected override _onDisable(): void {
    if (this._onErrorHandler) {
      window.removeEventListener('error', this._onErrorHandler);
      window.removeEventListener('unhandledrejection', this._onErrorHandler);
      this._onErrorHandler = undefined;
    }
  }

  private _onError(event: ErrorEvent | PromiseRejectionEvent): void {
    const isRejection = 'reason' in event;
    const originalError: unknown = isRejection ? event.reason : event.error;
    let error = originalError;

    // Cross-origin scripts deliver an ErrorEvent with `event.error` null but
    // a populated `event.message` (the canonical "Script error." sanitized
    // message). Treat that message as a string error so these events still
    // surface as an exception log instead of being silently dropped.
    // PromiseRejectionEvent has no analogous message field, so it stays a
    // no-op.
    if (
      error == null &&
      !isRejection &&
      typeof event.message === 'string' &&
      event.message.length > 0
    ) {
      error = event.message;
    }

    if (error == null) {
      // Emit a diag debug message so the drop is observable. Anything that
      // lands here had no usable signal (ErrorEvent with no error and no
      // message, or PromiseRejectionEvent rejected with null/undefined). Pass
      // the raw value too so the reader can tell null from undefined when
      // investigating a missing capture.
      this._diag.debug(
        isRejection
          ? 'ignored unhandledrejection event with no reason'
          : 'ignored error event with no error and no message',
        error,
      );
      return;
    }

    // Capture as a const so the type narrowing survives into the closure below.
    const capturedError = error;

    // This runs inside a global error listener, so an escaping throw would
    // re-trigger the listener and loop. Both attribute extraction (a rejection
    // can carry a value whose `stack` getter throws) and emit (a broken
    // LogRecordProcessor) can throw, so contain the whole path.
    this._safeExecute('failed to record exception', () => {
      const normalizedError = this._normalizeError(
        capturedError,
        isRejection ? undefined : event.message,
      );
      let errorAttributes: Attributes;
      if (typeof normalizedError === 'string') {
        errorAttributes = { [ATTR_EXCEPTION_MESSAGE]: normalizedError };
      } else {
        const { name, message, stack } = normalizedError;
        errorAttributes = { [ATTR_EXCEPTION_MESSAGE]: message };
        if (typeof name === 'string') {
          errorAttributes[ATTR_EXCEPTION_TYPE] = name;
        }
        if (typeof stack === 'string') {
          errorAttributes[ATTR_EXCEPTION_STACKTRACE] = stack;
        }
      }

      // Rejections carry no location, and ErrorEvent reports an unknown one
      // as an empty filename and zero line/column, so only set known values.
      if (!isRejection) {
        if (typeof event.filename === 'string' && event.filename.length > 0) {
          errorAttributes[ATTR_CODE_FILE_PATH] = event.filename;
        }
        if (typeof event.lineno === 'number' && event.lineno > 0) {
          errorAttributes[ATTR_CODE_LINE_NUMBER] = event.lineno;
        }
        if (typeof event.colno === 'number' && event.colno > 0) {
          errorAttributes[ATTR_CODE_COLUMN_NUMBER] = event.colno;
        }
      }

      const customAttributes = this._applyCustomAttributes(
        normalizedError,
        originalError,
      );

      const logRecord: LogRecord = {
        eventName: EXCEPTION_EVENT_NAME,
        severityNumber: SeverityNumber.ERROR,
        attributes: { ...errorAttributes, ...customAttributes },
      };

      this.logger.emit(logRecord);
    });
  }

  private _normalizeError(
    error: unknown,
    eventMessage?: string,
  ): ErrorLike | string {
    try {
      if (typeof error === 'object' && error !== null) {
        const candidate = error as Partial<Error>;
        // Keep Error-like values, including errors from another realm.
        if (typeof candidate.message === 'string') {
          return candidate as ErrorLike;
        }
      }
      return String(error);
    } catch {
      try {
        return Object.prototype.toString.call(error);
      } catch {
        // A Symbol.toStringTag getter or revoked Proxy can also throw.
      }
      return eventMessage || UNKNOWN_ERROR_MESSAGE;
    }
  }

  private _applyCustomAttributes(
    error: ErrorLike | string,
    originalError: unknown,
  ): Attributes {
    const hook = this._config.applyCustomAttributes;
    if (!hook) {
      return {};
    }
    return (
      this._safeExecute('applyCustomAttributes hook failed', () =>
        hook(error, originalError),
      ) ?? {}
    );
  }
}
