# Fetch emitted data changes

This compares `@opentelemetry/instrumentation-fetch` 0.223.0 with
`@opentelemetry/browser-instrumentation` 0.13.0, using `FetchInstrumentation`
from `experimental/fetch`. The configuration examples in
[the migration guide](../migration-guide.md) describe their own listed versions.

## Request span keys

Both versions emit `CLIENT` spans named after the normalized HTTP method. In
0.13.0, an unknown method such as `PROPFIND` uses `_OTHER` for both the span
name and `http.request.method`. The supplied spelling goes in
`http.request.method_original`. The built-in span attribute names stay the same.

| Key                            | Legacy output (0.223.0)                                                                                                  | New output (0.13.0)                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http.request.method`          | Normalized method, or `_OTHER` for an unknown method                                                                     | Same key and normalization                                                                                                                           |
| `http.request.method_original` | Original method when different from the normalized value                                                                 | Same key, conditional on a supplied original method                                                                                                  |
| `url.full`                     | Requested URL                                                                                                            | Requested URL, optionally changed by `sanitizeUrl`                                                                                                   |
| `server.address`               | Response hostname after a completed 200-399 response, otherwise the request hostname                                     | Request hostname at span creation, including redirected requests                                                                                     |
| `server.port`                  | Response port after a completed 200-399 response, otherwise the request port. Defaults to 80 for HTTP and 443 for HTTPS  | Request port at span creation, including redirected requests, with the same defaults                                                                 |
| `http.response.status_code`    | Completed response status, including `0` for a fulfilled opaque response. Usually `0` on rejection or a failed body read | Keeps the received status on a failed body read. Omitted on a typical rejection before headers. A fulfilled opaque response still reports `0`        |
| `error.type`                   | Status-code string for a completed response with status 400 or higher. Usually absent on rejection or a failed body read | Status-code string for a completed HTTP error. On a failed body read, the failure name (or message if unnamed) takes precedence over the status code |
| `http.request.body.size`       | With `measureRequestSize`, records nonzero estimates in bytes. Multipart estimates exclude framing                       | Same option and estimate. An empty `Blob` records `0`. An empty string passed as `RequestInit.body` leaves the key absent                            |

For example, if the body read fails with a `TypeError` after HTTP 500, 0.13.0
records both `http.response.status_code=500` and `error.type="TypeError"`. A
default `AbortError` leaves span status `UNSET` and omits `error.type`. A
network failure or `TimeoutError` sets span status `ERROR` and uses the failure
name or message for `error.type`. A custom abort reason with neither a name nor
a message sets `ERROR` and omits `error.type`.

Update scope filters from `@opentelemetry/instrumentation-fetch` to
`@opentelemetry/browser-instrumentation/fetch`. The scope version follows the
package version.

When tracing is suppressed at the `fetch()` call, 0.13.0 sends the request
without creating a span, running request or completion hooks, injecting trace
headers, or registering the request for timing correlation.
`ResourceTimingInstrumentation` applies its own filters independently.

## When the Fetch span ends

For a successful response with a body, `FetchInstrumentation` returns the
original response to the caller and reads a clone of the response body. The span
ends when JavaScript observes the end of the cloned body stream, which can be
after the `fetch()` promise resolves.

`PerformanceResourceTiming.responseEnd` records when the browser finished
receiving the response. A busy main thread can delay the stream completion
callback beyond that timestamp. The span still ends when the cloned stream
finishes if there is no Resource Timing entry, for example when the resource
timing buffer is full.

## Timing data moves from span events to logs

Register `ResourceTimingInstrumentation` and configure a logs pipeline. It emits
`browser.resource_timing` logs under the
`@opentelemetry/browser-instrumentation/resource-timing` scope. To collect only
fetch entries, set `initiatorTypes: ['fetch']`. Configure `ignoreUrls`
separately on the timing instrumentation.

Timing logs take `url.full` from the timing entry even when the request span was
excluded or its URL was changed by `sanitizeUrl`. Legacy fetch 0.301.2 redacts
URLs by default. To retain redaction in 0.13.0, configure `sanitizeUrl` on
`FetchInstrumentation` and redact timing log URLs separately in the logs
pipeline.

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
| `url.full`                                       | Resource URL from the timing entry                                     |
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

The logs have `severityNumber: 9` (`INFO`). Each log's timestamp is the entry's
`startTime`, when the browser started fetching the resource. A matching new
fetch/XHR span can supply their trace context. A timing record does not recreate
the legacy `CORS Preflight` child span, and a match is not guaranteed for every
request.

Legacy releases through 0.220.0 could emit `http.response_content_length` and
`http.response_content_length_uncompressed` on spans in the default and
`http/dup` modes. The uncompressed key was omitted when the sizes were equal.
Legacy 0.221.0 was the first release to omit both keys across all modes. Timing
logs in 0.13.0 emit both `browser.resource_timing.encoded_body_size` and
`browser.resource_timing.decoded_body_size` even when their values are equal.

## Sources

- [Legacy fetch implementation](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts)
- [Legacy timing helper](https://github.com/open-telemetry/opentelemetry-js/blob/92b844e8aa7d9655e4b3560154e912c4c1ced64d/experimental/packages/web-common/src/utils-resource-timings.ts)
- [Legacy content-length handling in 0.220.0](https://github.com/open-telemetry/opentelemetry-js/blob/40d67b7690a61bd9af0a4e5b5b9f4a14b11fc50e/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts#L331-L340)
- [Legacy content-length handling in 0.221.0](https://github.com/open-telemetry/opentelemetry-js/blob/76fa6b509e2b48d9cbee31cb37a2efc61dc4d384/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts#L280-L286)
- [Legacy fetch URL redaction in 0.301.2](https://github.com/open-telemetry/opentelemetry-js/blob/c6affabfca28258cddacf40bb7c5cc05761184ab/experimental/packages/opentelemetry-instrumentation-fetch/src/fetch.ts#L232)
- [New fetch implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/fetch/instrumentation.ts)
- [New request helpers](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/utils/request.ts)
- [New resource-timing implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/resource-timing/instrumentation.ts)
- [Historical fetch migration tests (legacy 0.223.0 and browser 0.11.0)](https://github.com/open-telemetry/opentelemetry-browser/blob/05debbf94db36d9db2c7954cb595308c81b3cc85/e2e-tests/migration/fetch-migration/fetch-migration.test.ts)
