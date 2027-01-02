# XHR emitted data changes

This compares `@opentelemetry/instrumentation-xml-http-request` 0.223.0 with
`@opentelemetry/browser-instrumentation` 0.13.0, using `XhrInstrumentation` from
`experimental/xhr`. The configuration examples in
[the migration guide](../migration-guide.md) describe their own listed versions.

## Request span keys

Both implementations emit HTTP client spans. No built-in span attribute is
renamed between these versions.

| Key                            | Legacy output                                                                                                       | New output and query impact                                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `http.request.method`          | Normalized method, or `_OTHER` for an unknown method                                                                | Same key and normalization                                                                                                            |
| `http.request.method_original` | Original method when different from the normalized value                                                            | Same key and condition                                                                                                                |
| `url.full`                     | Requested URL                                                                                                       | Same key, optionally changed by the new `sanitizeUrl` callback                                                                        |
| `server.address`               | Requested host                                                                                                      | Same key and requested host                                                                                                           |
| `server.port`                  | Requested port, including the default HTTP/HTTPS port                                                               | Same key and default-port rules                                                                                                       |
| `http.response.status_code`    | Received HTTP status when nonzero                                                                                   | Set on the `load` event, including status `0` if that event reports it. Omitted on abort, network error and timeout                   |
| `error.type`                   | HTTP status string for HTTP errors, `error` for network failure, `timeout` for timeout                              | HTTP status string for HTTP errors, `Error` for network failure, `TimeoutError` for timeout                                           |
| `http.request.body.size`       | With `measureRequestSize`, records `0` for an empty `Blob`. For a `Document`, measures the serialized page document | With the same option, omits a measured `0`. For a `Document`, measures the supplied document's serialized length in UTF-16 code units |

Both versions estimate `FormData` size by adding field name lengths, string
value lengths and `Blob` sizes. The estimate excludes multipart framing.

Intentional abort remains `UNSET` without `error.type`. Network failures and
timeouts remain span status `ERROR`. Update their `error.type` string filters.
The old status message `error` or `timeout` is no longer set on the new span.

Both versions use the normalized method as the span name and `CLIENT` as the
span kind. In 0.13.0, an unknown method such as `PROPFIND` gives both the span
name and `http.request.method` the value `_OTHER`. The supplied spelling goes in
`http.request.method_original`.

The span scope changes from `@opentelemetry/instrumentation-xml-http-request` to
`@opentelemetry/browser-instrumentation/xhr`. Its version follows the new
package. The span starts at `send()` instead of `open()`, using the context at
`send()`. Time before `send()` no longer contributes to its duration.

Legacy XHR runs `applyCustomAttributesOnSpan` before setting final HTTP
attributes. In 0.13.0 the hook runs afterward, so it can override
`http.response.status_code` or `error.type`. The new `requestHook(span, xhr)`
runs at `send()` before trace-header injection.

When tracing is suppressed at `send()`, 0.13.0 sends the request without
creating a span, running either hook, injecting trace headers or registering the
request for timing correlation. `ResourceTimingInstrumentation` still applies
its own filters.

## Removed XHR lifecycle span events

| Removed span event | Legacy trigger                            | Equivalent filter in 0.13.0                                  |
| ------------------ | ----------------------------------------- | ------------------------------------------------------------ |
| `open`             | `open()`                                  | None                                                         |
| `send`             | `send()`                                  | None                                                         |
| `loaded`           | Load with status below `299`              | `http.response.status_code < 299`                            |
| `abort`            | Request aborted                           | None                                                         |
| `error`            | Network error or load with status ≥ `299` | `error.type = "Error"` or `http.response.status_code >= 299` |
| `timeout`          | Request timed out                         | `error.type = "TimeoutError"`                                |

Loads with status `299` through `399` keep span status `UNSET`. Filtering only
on span status `ERROR` would miss them and include timeouts. Resource-timing
logs do not replace these lifecycle events.

## Timing data moves from span events to logs

Register `ResourceTimingInstrumentation` and configure a logs pipeline. The log
event name is `browser.resource_timing` and its scope is
`@opentelemetry/browser-instrumentation/resource-timing`. To collect only XHR
timings, set `initiatorTypes: ['xmlhttprequest']` on the timing instrumentation.
Configure its `ignoreUrls` separately from XHR.

Legacy network events carried timestamps on the span. The new keys are numeric
attributes on a separate log record, in milliseconds relative to the performance
time origin. They are not Unix timestamps. Timing values can be zero or
restricted by browser privacy and cross-origin timing rules. Old events could be
suppressed by `ignoreNetworkEvents` and zero-value filtering.

| Legacy span event name  | New log attribute                                 |
| ----------------------- | ------------------------------------------------- |
| `fetchStart`            | `browser.resource_timing.fetch_start`             |
| `domainLookupStart`     | `browser.resource_timing.domain_lookup_start`     |
| `domainLookupEnd`       | `browser.resource_timing.domain_lookup_end`       |
| `connectStart`          | `browser.resource_timing.connect_start`           |
| `secureConnectionStart` | `browser.resource_timing.secure_connection_start` |
| `connectEnd`            | `browser.resource_timing.connect_end`             |
| `requestStart`          | `browser.resource_timing.request_start`           |
| `responseStart`         | `browser.resource_timing.response_start`          |
| `responseEnd`           | `browser.resource_timing.response_end`            |

The resource-timing record also has the following keys, which have no matching
network span event in the compared legacy package:

| New log attribute                                | Value                                                                  |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| `url.full`                                       | URL from the timing entry (`entry.name`)                               |
| `browser.resource_timing.initiator_type`         | Resource initiator, such as `fetch` or `xmlhttprequest`                |
| `browser.resource_timing.duration`               | Resource load duration in milliseconds                                 |
| `browser.resource_timing.transfer_size`          | Transferred bytes, including headers                                   |
| `browser.resource_timing.encoded_body_size`      | Encoded body bytes                                                     |
| `browser.resource_timing.decoded_body_size`      | Decoded body bytes                                                     |
| `browser.resource_timing.redirect_start`         | Redirect start in milliseconds relative to the performance time origin |
| `browser.resource_timing.redirect_end`           | Redirect end on the same time basis                                    |
| `browser.resource_timing.worker_start`           | Service worker start on the same time basis                            |
| `browser.resource_timing.next_hop_protocol`      | Network protocol, for example `h2`                                     |
| `browser.resource_timing.render_blocking_status` | Render blocking status, when the browser exposes it                    |

The timing log keeps the entry's URL even when XHR excludes the request span or
changes its URL with `sanitizeUrl`. Legacy 0.301.2 redacted span URLs by
default. To retain redaction in 0.13.0, set `sanitizeUrl` on XHR and redact
`url.full` separately in the logs pipeline.

The logs have `severityNumber: 9` (`INFO`). Each log's timestamp is the entry's
`startTime`, when the browser started fetching the resource. A matching new
fetch/XHR span can supply their trace context. A timing record does not recreate
the legacy `CORS Preflight` child span, and a match is not guaranteed for every
request.

Legacy releases through 0.220.0 could emit `http.response_content_length` and
`http.response_content_length_uncompressed` on spans in the default and
`http/dup` modes. The uncompressed attribute was omitted when the sizes matched.
Legacy 0.221.0 was the first release to omit both keys in all modes. In 0.13.0,
timing logs emit `browser.resource_timing.encoded_body_size` and
`browser.resource_timing.decoded_body_size` even when the two sizes are equal.

## Sources

- [Legacy XHR implementation](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/xhr.ts)
- [Legacy XHR event names](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/enums/EventNames.ts)
- [Legacy timing helper](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/web-common/src/utils-resource-timings.ts)
- [Legacy XHR request-body measurement](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/utils.ts)
- [Legacy 0.220.0 content-length modes](https://github.com/open-telemetry/opentelemetry-js/blob/40d67b7690a61bd9af0a4e5b5b9f4a14b11fc50e/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/xhr.ts#L339-L348)
- [Legacy 0.221.0 content-length cutoff](https://github.com/open-telemetry/opentelemetry-js/blob/76fa6b509e2b48d9cbee31cb37a2efc61dc4d384/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/xhr.ts#L294-L300)
- [Legacy 0.301.2 URL redaction](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-xml-http-request/src/xhr.ts#L342)
- [New XHR implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/xhr/instrumentation.ts)
- [New XHR configuration](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/xhr/types.ts)
- [New XHR tests](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/xhr/instrumentation.test.ts)
- [New request-body measurement and method normalization](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/utils/request.ts)
- [New resource-timing implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/resource-timing/instrumentation.ts)
