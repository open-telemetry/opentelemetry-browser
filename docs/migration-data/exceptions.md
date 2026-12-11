# Exception emitted data changes

This compares `@opentelemetry/instrumentation-web-exception` 0.17.0 with
`@opentelemetry/browser-instrumentation` 0.13.0, using `ErrorsInstrumentation`
from `experimental/errors`. Return to
[the migration guide](../migration-guide.md) for configuration and SDK setup.

## Log keys and envelope fields

Both packages emit exception log records for uncaught errors and unhandled
promise rejections. No built-in attribute key is removed, added or renamed
between these versions. A logs pipeline remains necessary.

| Field or attribute     | Legacy output                                                                  | New output and query impact                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `eventName`            | `exception`                                                                    | Unchanged                                                                                                             |
| `exception.type`       | Reads `name` from non-string values. Absent for strings.                       | Reads `name` from objects with a string `message`, even when `name` is not a string. Absent for normalized strings.   |
| `exception.message`    | Uses a string directly or reads the value's `message` property when available. | Preserves strings, including `""`, and uses an object's string `message` directly. Stringifies other non-null values. |
| `exception.stacktrace` | Reads `stack` from non-string values. Absent for strings.                      | Reads `stack` from objects with a string `message`, even when `stack` is not a string. Absent for normalized strings. |
| `severityNumber`       | `17` (`ERROR`)                                                                 | Unchanged                                                                                                             |
| `timestamp`            | Explicit current time supplied by the instrumentation                          | Not supplied by the instrumentation, the logs SDK supplies its default                                                |
| `observedTimestamp`    | Explicit current time supplied by the instrumentation                          | Not supplied by the instrumentation, the logs SDK supplies its default                                                |
| Scope name             | `@opentelemetry/instrumentation-web-exception`                                 | `@opentelemetry/browser-instrumentation/errors`                                                                       |
| Scope version          | `0.17.0`                                                                       | `0.13.0`                                                                                                              |

Update scope filters to use the new scope name and version. An unhandled
rejection with `17` produces empty attributes (`{}`) in the legacy package. In
0.13.0, its `exception.message` is `"17"`. A plain object such as
`{ status: 500 }` produces `"[object Object]"`.

When `event.error` is null or undefined, 0.13.0 uses a nonempty
`ErrorEvent.message`, including `"Script error."`. It skips error events with
neither value and unhandled rejections with a null or undefined reason.

To stringify a value, 0.13.0 tries `String(value)`. If that throws, it tries
`Object.prototype.toString.call(value)`. If both throw, it uses a nonempty
`ErrorEvent.message` if available or `"Unknown error"` otherwise.

The legacy package calls `applyCustomAttributes(originalError)`. Version 0.13.0
calls `applyCustomAttributes(normalizedError, originalError)`. Read the second
argument to access properties on a custom rejection object. Both versions merge
returned attributes last, so they can override the built-in attributes. If the
hook throws, 0.13.0 still emits the log with its built-in attributes.

## Sources

- [Legacy exception implementation](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/207b9dd1c7e30c12d5dec0e54e476e361b209484/packages/instrumentation-web-exception/src/instrumentation.ts)
- [Errors implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/errors/instrumentation.ts)
- [Custom attribute hook type](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/errors/types.ts)
- [Errors tests](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/errors/instrumentation.test.ts)
