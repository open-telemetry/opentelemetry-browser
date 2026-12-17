# User interaction emitted data changes

This compares `@opentelemetry/instrumentation-user-interaction` 0.68.0 with
`@opentelemetry/browser-instrumentation` 0.13.0, using
`UserActionInstrumentation` from `experimental/user-action`. Return to
[the migration guide](../migration-guide.md) for configuration and SDK setup.

## Spans become click log records

The legacy package defaults to `eventNames: ['click']`. Without Zone.js, a click
can create one span per wrapped listener that runs, or none if no handler runs.

In 0.13.0, the default `autoCapturedActions: ['click']` listens on `document` in
the capture phase. A matching click emits one `browser.user_action.click` log
even if there is no application handler or a target handler stops bubbling. Set
`autoCapturedActions: []` to disable automatic capture.

Configure a logger provider and a logs export pipeline. The click log creates no
interaction span. Any trace ID and span ID on the log come from the span active
when the log is emitted. A request started inside the click handler no longer
has a click span as its parent.

| Legacy span field or attribute                                               | New log field or attribute             | Change                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Span name, normally the DOM event name and sometimes updated to a route name | `eventName: browser.user_action.click` | Signal and naming change, not a span rename                                                                                                                                                                                                                                      |
| `event_type`                                                                 | No corresponding attribute             | Removed. The log event name identifies a click, arbitrary configured DOM event names are not supported                                                                                                                                                                           |
| `target_element`                                                             | `browser.tag_name`                     | Legacy accepts `HTMLElement` targets. 0.13.0 also captures SVG `Element` targets. A click on a `<path>` inside a `<button>` records `browser.tag_name: "path"`, the path's CSS selector and its own `data-otel-*` attributes. Only the clicked target is checked for `disabled`. |
| `target_xpath`                                                               | `browser.css_selector`                 | Replaced by a CSS selector, not an XPath string. Update consumers that parse or group by XPath                                                                                                                                                                                   |
| `url.full`                                                                   | `browser.document.url.full`            | The click instrumentation omits the page URL. The Browser SDK's `DocumentLogRecordProcessor` adds it when its configured document provider returns a URL.                                                                                                                        |
| No corresponding attribute                                                   | `browser.mouse_event.button`           | A primary `click` records `left`, a middle-button `auxclick` records `middle`, and a right-button `contextmenu` records `right`. A right-button `auxclick` is ignored.                                                                                                           |
| No corresponding attribute                                                   | `browser.page.x`                       | New log attribute, click `pageX` coordinate                                                                                                                                                                                                                                      |
| No corresponding attribute                                                   | `browser.page.y`                       | New log attribute, click `pageY` coordinate                                                                                                                                                                                                                                      |
| No corresponding attribute                                                   | `browser.element.attributes`           | New log attribute, a map of target-element `data-otel-*` attributes with that prefix removed                                                                                                                                                                                     |
| No log severity                                                              | `severityNumber: 9` (`INFO`)           | New log envelope field                                                                                                                                                                                                                                                           |
| Span start/end timestamps, duration and span ID                              | Log timestamp                          | The timestamp records when the click was observed. Interaction duration is unavailable.                                                                                                                                                                                          |

The scope name changes from `@opentelemetry/instrumentation-user-interaction` to
`@opentelemetry/browser-instrumentation/user-action`. The new scope version is
`0.13.0`.

Move custom attributes from `shouldPreventSpanCreation` to a
`LogRecordProcessor` registered with the `LoggerProvider`. The
`applyCustomLogRecordData` hook is deprecated. If `shouldPreventSpanCreation`
also suppressed individual clicks, migrate that filtering separately.
`UserActionInstrumentation` has no per-event veto.

## Sources

- [Legacy interaction implementation](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/207b9dd1c7e30c12d5dec0e54e476e361b209484/packages/instrumentation-user-interaction/src/instrumentation.ts)
- [Legacy attribute names](https://github.com/open-telemetry/opentelemetry-js-contrib/blob/207b9dd1c7e30c12d5dec0e54e476e361b209484/packages/instrumentation-user-interaction/src/enums/AttributeNames.ts)
- [New user-action implementation](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/user-action/instrumentation.ts)
- [New user-action configuration](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/user-action/types.ts)
- [New attribute definitions](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/user-action/semconv.ts)
- [New user-action tests](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/instrumentation/src/user-action/instrumentation.test.ts)
- [Browser SDK document log record processor](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.13.0/packages/sdk/src/document/DocumentLogRecordProcessor.ts)
