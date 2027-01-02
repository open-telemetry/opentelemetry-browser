# Document load emitted data changes

| Package                                        | Version |
| ---------------------------------------------- | ------- |
| `@opentelemetry/instrumentation-document-load` | 0.71.1  |
| `@opentelemetry/browser-instrumentation`       | 0.15.0  |

The `DocumentLoadInstrumentation` only creates the `documentLoad` span. To see
the timing logs, you must add the `NavigationTimingInstrumentation` and
`ResourceTimingInstrumentation` and set up log exporting.

## Spans and log records

| Legacy signal                     | Browser 0.15.0                                                                                  | Instrumentation entry point      |
| --------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------- |
| `documentLoad` span               | `documentLoad` span                                                                             | `experimental/document-load`     |
| `documentFetch` child span        | `browser.navigation_timing` log                                                                 | `experimental/navigation-timing` |
| `resourceFetch` child span        | `browser.resource_timing` log per captured resource                                             | `experimental/resource-timing`   |
| `firstPaint` span event           | No equivalent                                                                                   |                                  |
| `firstContentfulPaint` span event | `browser.web_vital` log with `browser.web_vital.name = fcp`, value in `browser.web_vital.value` | `experimental/web-vitals`        |

| Key or property               | Legacy 0.71.1                                                     | Browser 0.15.0                                                                             |
| ----------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `documentLoad` start and end  | `fetchStart` to `loadEventEnd`                                    | `max(fetchStart, 0)` to `loadEventEnd`, fallback to a valid `loadEventStart` after retries |
| `url.full` on `documentLoad`  | Redacted `location.href`                                          | Sanitized navigation entry `name`                                                          |
| `url.full` on child spans     | Redacted document or resource URL                                 | `url.full` on the corresponding timing log, from the entry's `name`                        |
| `user_agent.original`         | `documentLoad` span attribute                                     | Removed from the span                                                                      |
| `applyCustomAttributesOnSpan` | Callbacks for `documentLoad`, `documentFetch` and `resourceFetch` | No equivalent callbacks                                                                    |
| `<meta name="traceparent">`   | Parent context for `documentLoad`                                 | Parent context for `documentLoad` with a W3C Trace Context propagator                      |

## Span events to log attributes

| Legacy `documentLoad` event  | `browser.navigation_timing` attribute (ms from `performance.timeOrigin`) |
| ---------------------------- | ------------------------------------------------------------------------ |
| `fetchStart`                 | `browser.resource_timing.fetch_start`                                    |
| `unloadEventStart`           | `browser.navigation_timing.unload_event_start`                           |
| `unloadEventEnd`             | `browser.navigation_timing.unload_event_end`                             |
| `domInteractive`             | `browser.navigation_timing.dom_interactive`                              |
| `domContentLoadedEventStart` | `browser.navigation_timing.dom_content_loaded_event_start`               |
| `domContentLoadedEventEnd`   | `browser.navigation_timing.dom_content_loaded_event_end`                 |
| `domComplete`                | `browser.navigation_timing.dom_complete`                                 |
| `loadEventStart`             | `browser.navigation_timing.load_event_start`                             |
| `loadEventEnd`               | `browser.navigation_timing.load_event_end`                               |

| Legacy `documentFetch` or `resourceFetch` event | `browser.navigation_timing` or `browser.resource_timing` attribute (ms from `performance.timeOrigin`) |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `fetchStart`                                    | `browser.resource_timing.fetch_start`                                                                 |
| `domainLookupStart`                             | `browser.resource_timing.domain_lookup_start`                                                         |
| `domainLookupEnd`                               | `browser.resource_timing.domain_lookup_end`                                                           |
| `connectStart`                                  | `browser.resource_timing.connect_start`                                                               |
| `secureConnectionStart`                         | `browser.resource_timing.secure_connection_start`                                                     |
| `connectEnd`                                    | `browser.resource_timing.connect_end`                                                                 |
| `requestStart`                                  | `browser.resource_timing.request_start`                                                               |
| `responseStart`                                 | `browser.resource_timing.response_start`                                                              |
| `responseEnd`                                   | `browser.resource_timing.response_end`                                                                |

## Additional timing attributes

| Log record                                                | New attribute                                    | Value                                  |
| --------------------------------------------------------- | ------------------------------------------------ | -------------------------------------- |
| `browser.navigation_timing` and `browser.resource_timing` | `browser.resource_timing.duration`               | Entry duration (ms)                    |
| `browser.navigation_timing` and `browser.resource_timing` | `browser.resource_timing.transfer_size`          | Bytes                                  |
| `browser.navigation_timing` and `browser.resource_timing` | `browser.resource_timing.encoded_body_size`      | Bytes                                  |
| `browser.navigation_timing` and `browser.resource_timing` | `browser.resource_timing.decoded_body_size`      | Bytes                                  |
| `browser.navigation_timing`                               | `browser.navigation_timing.type`                 | Navigation type                        |
| `browser.navigation_timing`                               | `browser.navigation_timing.redirect_count`       | Redirect count                         |
| `browser.resource_timing`                                 | `browser.resource_timing.initiator_type`         | Initiator type                         |
| `browser.resource_timing`                                 | `browser.resource_timing.redirect_start`         | ms from `performance.timeOrigin`       |
| `browser.resource_timing`                                 | `browser.resource_timing.redirect_end`           | ms from `performance.timeOrigin`       |
| `browser.resource_timing`                                 | `browser.resource_timing.worker_start`           | ms from `performance.timeOrigin`       |
| `browser.resource_timing`                                 | `browser.resource_timing.next_hop_protocol`      | Negotiated protocol                    |
| `browser.resource_timing`                                 | `browser.resource_timing.render_blocking_status` | Render blocking status, when available |

## Trace and span IDs on timing logs

Here is an example using Chrome. In this case, the original HTML had an image
with a certain URL and a request for the same image URL was made after the page
loaded. Only the first request was logged with the `documentLoad` span's trace
ID and span ID.

| Timing log                                                  | Context in 0.15.0                                                                                                                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `browser.navigation_timing`                                 | Stored `documentLoad` context at emission. After load, register `DocumentLoadInstrumentation` before `NavigationTimingInstrumentation`.  |
| `browser.resource_timing` with a matching Fetch or XHR span | The matching client span                                                                                                                 |
| `browser.resource_timing` without a matching client span    | Stored `documentLoad` context only when `fetchStart` is at or after the load span start and `responseEnd` is at or before its stored end |

## Sources

- [Migration guide](../migration-guide.md#document-load-timing-and-trace-gaps)
- [Legacy document load](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/1c132aa96a5f4a45f639af540d08de7003600941/packages/instrumentation-document-load/src/instrumentation.ts)
- [Legacy network events](https://github.com/open-telemetry/opentelemetry-js/blob/612ab77be06833732005165ed9184329dbfec6cd/experimental/packages/web-common/src/utils-resource-timings.ts)
- [Document load](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/document-load/instrumentation.ts)
- [Document load context](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/document-load/context.ts)
- [Navigation timing](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/navigation-timing/instrumentation.ts)
- [Resource timing](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/resource-timing/instrumentation.ts)
- [Web Vitals](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/web-vitals/instrumentation.ts)
