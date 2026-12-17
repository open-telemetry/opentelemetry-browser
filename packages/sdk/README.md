# OpenTelemetry SDK for Browsers

[![NPM Published Version][npm-img]][npm-url]
[![Apache License][license-image]][license-image]

**Note: This is an experimental package under active development. New releases
may include breaking changes. See [VERSIONING.md](../../VERSIONING.md).**

This package provides the required components to start an OpenTelemetry SDK for
Browser including logs and traces. Metrics are out of the scope for now
<!-- TODO: add referecnce to the discussion about metrics for browser  -->

For existing `opentelemetry-js` browser setups, see the
[migration guide](../../docs/migration-guide.md) before replacing SDK
initialization or instrumentations.

## Quick Start

**Note: This documentation assumes you have a bundler in your tool chain that
can handle ESM modules.**

To get started you need to install `@opentelemetry/browser-sdk` and any
appropriate instrumentation for the events or tasks performed by your
application.

### Installation

```bash
# Install the package and the required API peer dependency
npm install @opentelemetry/browser-sdk @opentelemetry/api@^1.10.0

# Install the instrumentations
npm install @opentelemetry/browser-instrumentation
```

`@opentelemetry/api` is a **peer dependency** and **1.10.x is required** (the
same `>=1.10.0 <1.11.0` range the `@opentelemetry/browser-instrumentation`
package pins). Install it for every application, not only for manual
instrumentation: the SDK imports the `logs` API from `@opentelemetry/api` at
runtime, and that export only exists from 1.10.0, so an application still on
1.9.x fails to bundle with a missing export before the SDK ever starts.

### Bundler requirements

The SDK depends on the OpenTelemetry JS 3.x packages (`@opentelemetry/core`,
`resources`, `sdk-trace`, `sdk-logs` and the OTLP exporters), which resolve
their platform-specific code through subpath imports (the `#platform` entries in
their package `imports` maps). The bundler or test runner must resolve those
maps:

- **Vite** supports subpath imports out of the box (this repository's examples
  and e2e tests are built with it)
- **webpack** 5.54+ (webpack 4 cannot resolve `#platform` and fails on the
  specifier)
- **Jest** 29.4+ when your tests import the SDK
- **Parcel** with the `packageExports` flag enabled

A bundler without this support fails to resolve the `#platform` specifier. The
supported bundler matrix is tracked in
[#10](https://github.com/open-telemetry/opentelemetry-browser/issues/10).

### Initialize the SDK

The Browser SDK should be loaded and started as soon as possible for better
measurements and to avoid any other library to patch or modify browser APIs used
by the SDK and the instrumentations. Loading the SDK after some library has
pacthed Browser's API may affect the behavior of the internal components, like
exporters, and instrumentations in unexpected ways.

This example shows how to setup the SDK exporting logs and traces to an OTLP
collector with a couple of customized headers.

```javascript
import { quickStartBrowserSdk } from '@opentelemetry/browser-sdk';

// Start the SDK
const sdk = quickStartBrowserSdk({
  // Optional - possible values are: ALL, VERBOSE, DEBUG, INFO, WARN, ERROR, NONE. Default value is 'INFO'
  logLevel: 'INFO',
  // Optional - name of the service being instrumented. Default value is 'unknown_service'
  serviceName: 'my-service',
  // Optional - version of the service. Default value is undefined
  serviceVersion: '1.0',
  // Required - base URL of the collector. Logs are sent to `<base>/v1/logs` and
  // traces to `<base>/v1/traces`, keeping any path and query of the base URL
  exportBaseUrl: 'https://collector.mycompany.com',
  // Optional - Headers to be added in each export request for all signals
  exportHeaders: { foo: 'bar' },
});
```

If you need a deeper control of the configuration the `startBrowserSdk` function
accepts an extended configuration object to tune some other component and also
apply specific configuration per signal. The following example sets some extra
resource attributes and the limits for spans and log records.

```javascript
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { startBrowserSdk } from '@opentelemetry/browser-sdk';

// Start the SDK
const sdk = startBrowserSdk({
  // Optional - possible values are: ALL, VERBOSE, DEBUG, INFO, WARN, ERROR, NONE. Default value is 'INFO'
  logLevel: 'INFO',
  // Optional - name of the service being instrumented. Default value is 'unknown_service'
  serviceName: 'my-service',
  // Optional - version of the service. Default value is undefined
  serviceVersion: '1.0',
  // Optional - attributes to append to the resource. Default value is undefined
  resourceAttributes: {
    'browser.has_speech_recognition': typeof SpeechRecognition === 'function',
  },
  // Optional - headers sent with the export requests of every signal
  exportConfig: {
    headers: { foo: 'bar' },
  },
  // Optional - list of instrumentations to enable when the SDK starts
  instrumentations: [
    new FetchInstrumentation({ propagateTraceHeaderCorsUrls: [/.*/] }),
  ],
  // Optional - logs signal configuration. Without it, logs do not start; at
  // least one signal is required. Set an export URL or `processors`, or the SDK
  // does not start. See below for more options
  logs: {
    exportConfig: { url: 'https://collector.mycompany.com/v1/logs' },
    logRecordLimits: { attributeCountLimit: 128 },
  },
  // Optional - traces signal configuration. Without it, traces do not start.
  // Set an export URL or `processors`, or the SDK does not start. See below for
  // more options
  traces: {
    exportConfig: { url: 'https://collector.mycompany.com/v1/traces' },
    spanLimits: { attributeCountLimit: 128 },
  },
});

// You can also use the `shutdown` method to gracefuly shut down the SDK and stop collection and
// data export.
sdk.shutdown().then(
  () => console.log('SDK shut down successfully'),
  (err) => console.log('Error shutting down SDK', err),
);
```

You can include the code in a separate file or in the main entry point of your
application. Your bundler should pull the dependencies and set the final code in
the build/dist folder. The first option is recomended because you can ensure the
SDK is loaded first in you HTML before any lib or framework touches the `Window`
object.

### Initialize the SDK for a specific Signal

The previous example configures logs and traces signals. Although this is
conveinent there might be scenarios when you don't need a specific signal and
don't want to pay the toll of sending unused code to your clients. As an example
if none of the selected instrumentations send traces there is no need to setup
the traces SDK.

For that purpose `@opentelemetry/browser-sdk` provides functions to start signal
specific SDKs (logs, traces) independently. Each signal SDK function has its own
subpath point so bundlers can easily tree shake the code related to other
signals.

| Subpath                                       | Purpose                                                                                               |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `@opentelemetry/browser-sdk/logs`             | `startLogsSdk` — sets up logs and sets the global LoggerProvider (unless `setGlobals` is `false`)     |
| `@opentelemetry/browser-sdk/traces`           | `startTracesSdk` — sets up traces and sets the global TracerProvider (unless `setGlobals` is `false`) |
| `@opentelemetry/browser-sdk/browser-detector` | `browserDetector` — detect browser resource attributes                                                |

#### Initialize logs SDK

This example shows how to setup the logs SDK exporting to a specific OTLP
endpoint URL with a couple of customized headers.

```javascript
import { startLogsSdk } from '@opentelemetry/browser-sdk/logs';

// Start the SDK
const logsSdk = startLogsSdk({
  // Optional - possible values are: ALL, VERBOSE, DEBUG, INFO, WARN, ERROR, NONE. Default value is 'INFO'
  logLevel: 'INFO',
  // Optional - name of the service being instrumented. Default value is 'unknown_service'
  serviceName: 'my-service',
  // Optional - version of the service. Default value is undefined
  serviceVersion: '1.0',
  // Optional - attributes to append to the resource. Default value is undefined
  resourceAttributes: {
    'browser.has_speech_recognition': typeof SpeechRecognition === 'function',
  },
  // Optional - configuration for HTTP exporter. Default is no OTLP exporter; use `processors` or set this object.
  // Note: this config expects the full URL. Signal path is not added.
  exportConfig: {
    url: 'https://collector.mycompany.com/v1/logs',
    headers: { foo: 'bar' },
  },
  // Optional - record limits. Default is undefined.
  logRecordLimits: { attributeCountLimit: 128 },
  // See the configuration section below for additional configuration options
});

// You can also use the `shutdown` method to gracefuly shut down the logs SDK and stop collection and
// data export.
logsSdk.shutdown().then(
  () => console.log('SDK shut down successfully'),
  (err) => console.log('Error shutting down SDK', err),
);
```

#### Initialize traces SDK

This example shows how to setup the traces SDK exporting to a specific OTLP
endpoint URL with a couple of customized headers.

```javascript
import { startTracesSdk } from '@opentelemetry/browser-sdk/traces';

// Start the SDK
const tracesSdk = startTracesSdk({
  // Optional - possible values are: ALL, VERBOSE, DEBUG, INFO, WARN, ERROR, NONE. Default value is 'INFO'
  logLevel: 'INFO',
  // Optional - name of the service being instrumented. Default value is 'unknown_service'
  serviceName: 'my-service',
  // Optional - version of the service. Default value is undefined
  serviceVersion: '1.0',
  // Optional - attributes to append to the resource. Default value is undefined
  resourceAttributes: {
    'browser.has_speech_recognition': typeof SpeechRecognition === 'function',
  },
  // Optional - configuration for HTTP exporter. Default is no OTLP exporter; use `processors` or set this object.
  // Note: this config expects the full URL. Signal path is not added.
  exportConfig: {
    url: 'https://collector.mycompany.com/v1/traces',
    headers: { foo: 'bar' },
  },
  // Optional - span limits. Default is undefined.
  spanLimits: { attributeCountLimit: 128 },
  // See the configuration section below for additional configuration options
});

// You can also use the `shutdown` method to gracefuly shut down the traces SDK and stop collection and
// data export.
tracesSdk.shutdown().then(
  () => console.log('SDK shut down successfully'),
  (err) => console.log('Error shutting down SDK', err),
);
```

### Instrumentations

Pass the [browser instrumentations from this repo](../instrumentation) in the
`instrumentations` option. The SDK calls `enable()` on each one with its own
tracer provider, logger provider and propagator. On `shutdown()`, it calls
`disable()` on each one.

Do not mix them with the classic instrumentations from `opentelemetry-js` or
`opentelemetry-js-contrib`. Those cannot detect our patches, so two
instrumentations for the same API would record every call twice.

The option is available in `quickStartBrowserSdk` and `startBrowserSdk`. The
standalone signal SDKs (`startLogsSdk` and `startTracesSdk`) do not take it.

```javascript
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { quickStartBrowserSdk } from '@opentelemetry/browser-sdk';

const sdk = quickStartBrowserSdk({
  exportBaseUrl: 'https://collector.mycompany.com',
  instrumentations: [
    new FetchInstrumentation({ propagateTraceHeaderCorsUrls: [/.*/] }),
  ],
});
```

Pass each instrumentation to one SDK only. Do not also call `enable()` on it
yourself with other providers. An instrumentation keeps the providers from its
first `enable()`.

#### Consent

To wait for user consent, start the SDK with `enabled: false`. Then call
`sdk.enable()` and `sdk.disable()` when the user changes their choice:

```javascript
const sdk = startBrowserSdk({
  enabled: false,
  traces: {
    exportConfig: { url: 'https://collector.mycompany.com/v1/traces' },
  },
  instrumentations: [new FetchInstrumentation()],
});

onConsent(() => sdk.enable());
onRevoke(() => sdk.disable());
```

Consent covers the instrumentations only. The providers and exporters still run,
so your own manual spans and logs are still recorded and exported.
`sdk.disable()` does not drop data. Data that was recorded before it is still
exported.

### Browser resource detection

The `@opentelemetry/browser-sdk/browser-detector` subpath exports a resource
detector for browser attributes. It detects the user agent and preferred
language, plus platform, brands, and mobile status when the User-Agent Client
Hints API is available. Detection is opt-in:

```javascript
import { startBrowserSdk } from '@opentelemetry/browser-sdk';
import { browserDetector } from '@opentelemetry/browser-sdk/browser-detector';

const sdk = startBrowserSdk({
  serviceName: 'my-app',
  resourceDetectors: [browserDetector],
  traces: {
    exportConfig: { url: 'https://collector.mycompany.com/v1/traces' },
  },
});
```

Detectors run once and logs and traces share the same resource, available as
`sdk.resource` for custom providers. Startup stays synchronous; built-in
processors wait for pending resource attributes before exporting. Before reading
pending attributes yourself, await `sdk.resource.waitForAsyncAttributes()`.

## Configuration

### Common configuration

The following configuration options are common to each independent SDK. When
using `startBrowserSdk` which combines all signals these options are accepted
and the top level of the configuration and they don't need to be in signal
specific configuration. See the example below.

```javascript
// Signal SDK accepts some configs
startLogsSdk({ serviceName: 'my-serivce' });

// When starting all at once...
startBrowserSdk({
  // this option goes on top (so it's aplied for all signals)
  serviceName: 'my-serivce',
  logs: {
    // there is no need to specify `serviceName` here
    exportConfig: { url: 'https://collector.mycompany.com/v1/logs' },
  },
});
```

#### enabled

Only for `quickStartBrowserSdk` and `startBrowserSdk`. Set `enabled: false` to
start the SDK without enabling the instrumentations. Call `sdk.enable()` later
to enable them. See [Consent](#consent). Default value is `true`.

#### setGlobals

Set `setGlobals: false` when another SDK on the page already owns the globals,
for example when two teams each start their own SDK. The SDK then does not set
the global tracer provider, logger provider, propagator or context manager. With
`startBrowserSdk`, the instrumentations still get this SDK's providers and
propagator. Default value is `true`.

With `setGlobals: false` the SDK sets no context manager. Span parent and child
links then use the context manager that another SDK on the page has set. With no
other SDK, fetch and XHR spans have no parent.

```javascript
startBrowserSdk({
  setGlobals: false,
  traces: {
    exportConfig: { url: 'https://collector.mycompany.com/v1/traces' },
  },
  instrumentations: [new FetchInstrumentation()],
});
```

#### logLevel

Log level for SDK's internal logger. Default value is 'INFO'. If the value is
set to 'DEBUG' or higher the SDK functions will append a console exporter to
ease inspection of the data being send.

#### serviceName

Sets the value of the
[service.name](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/service.md#service-name)
resource attribute.

#### serviceVersion

Sets the value of the
[service.version](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/registry/attributes/service.md#service-version)
resource attribute.

#### resourceAttributes

Key-value pairs to be used as resource attributes. They override detection.
`serviceName` and `serviceVersion` take precedence over their corresponding
attributes.

#### resource

Only for `startLogsSdk` and `startTracesSdk`. A pre-built resource used
unchanged, so it can't be combined with `serviceName`, `serviceVersion`, or
`resourceAttributes`. Pass the same object to both to share it.

#### resourceDetectors

Only for `startBrowserSdk` and `quickStartBrowserSdk`. A list of resource
detectors to run once for all signals; later detectors win collisions. No
detectors run by default. See
[Browser resource detection](#browser-resource-detection).

### Logs configuration

#### processorConfig

Object containing configuration options for the batch processing of log records.
These options are:

- `scheduledDelayMillis`: Delay interval (in milliseconds) between two
  consecutive exports.
- `exportTimeoutMillis`: Maximum allowed time (in milliseconds) to export data.
- `maxQueueSize`: Maximum queue size.
- `maxExportBatchSize`: Maximum batch size.

Note: when `exportConfig` is omitted, no OTLP exporter is added and
`batchProcessorConfig` has no effect. See [processors](#processors).

Note: you can pass this option to `startBrowserSdk` if you want to apply the
same to all signals. If the option is defined at the top level and within the
signal configuration the later wins.

#### exportConfig

Object containing configuraiton options for the HTTP log record exporter. These
options are:

- `url`: The full URL to send logs to, used as is, for example
  `https://collector.mycompany.com/v1/logs`.
- `headers`: Key-value pairs to be used as headers associated with HTTP
  requests.

Note: this option is required if you want the SDK to handle HTTP LogRecord
exports. If it is not set, configure `processors` to export to a collector
endpoint. See [processors](#processors).

Note: `startBrowserSdk` also takes `exportConfig.headers` at the top level, sent
with the export requests of every signal. When the signal sets a header with the
same name, in any case, the signal's value is used. The top level takes no
`url`.

Note: an invalid `url` stops the whole browser SDK from starting, including the
other signals and any `processors` they define. It logs a `diag.error` and
returns a no-op SDK (with `invalidConfig: true`, so callers can detect it)
instead of starting and silently dropping the telemetry it cannot export. The
`url` must be an absolute `http` or `https` URL. A `logs` configuration with
neither `url` nor `processors` stops the SDK the same way, unless `logLevel` is
`DEBUG` or louder, which adds the console exporter.

#### logRecordLimits

Object containing configuraiton options log record limits. These options are:

- `attributeValueLengthLimit`: Maximum allowed attribute value size.
- `attributeCountLimit`: Maximum allowed attribute count.

#### processors

List of LogRecordProcessor for the logger provider. When set, these are used
instead of the default OTLP `BatchLogRecordProcessor`. To also export over OTLP
alongside them, additionally set `exportConfig` — this appends a
`BatchLogRecordProcessor` (tuned by `batchProcessorConfig`). When `exportConfig`
is omitted, no OTLP exporter is added and `batchProcessorConfig` has no effect.

### Traces configuration

#### processorConfig

Object containing configuraiton options for the batch processing of spans. These
options are:

- `scheduledDelayMillis`: Delay interval (in milliseconds) between two
  consecutive exports.
- `exportTimeoutMillis`: Maximum allowed time (in milliseconds) to export data.
- `maxQueueSize`: Maximum queue size.
- `maxExportBatchSize`: Maximum batch size.

Note: when `exportConfig` is omitted, no OTLP exporter is added and
`batchProcessorConfig` has no effect. See [processors](#processors).

Note: you can pass this option to `startBrowserSdk` if you want to apply the
same to all signals. If the option is defined at the top level and within the
`traces` signal configuration the later wins.

#### exportConfig

Object containing configuraiton options for the HTTP span exporter. These
options are:

- `url`: The full URL to send spans to, used as is, for example
  `https://collector.mycompany.com/v1/traces`.
- `headers`: Key-value pairs to be used as headers associated with HTTP
  requests.

Note: this option is required if you want the SDK to handle HTTP Span exports.
If it is not set, configure `processors` to export to a collector endpoint. See
[processors](#processors).

Note: `startBrowserSdk` also takes `exportConfig.headers` at the top level, sent
with the export requests of every signal. When the signal sets a header with the
same name, in any case, the signal's value is used. The top level takes no
`url`.

Note: an invalid `url` stops the SDK from starting — it logs a `diag.error` and
returns a no-op SDK (with `invalidConfig: true`, so callers can detect it)
instead of starting and silently dropping the telemetry it cannot export. A
`traces` configuration with neither `url` nor `processors` stops the SDK the
same way, unless `logLevel` is `DEBUG` or louder, which adds the console
exporter.

#### spanLimits

Object containing configuraiton options span limits. These options are:

- `attributeValueLengthLimit`: Maximum allowed attribute value size.
- `attributeCountLimit`: Maximum allowed attribute count.
- `linkCountLimit`: Maximum allowed link count.
- `eventCountLimit`: Maximum allowed event count.
- `attributePerEventCountLimit`: Maximum allowed attribute count per span event.
- `attributePerLinkCountLimit`: Maximum allowed attribute count per span link.

#### processors

List of SpanProcessor for the tracer provider. When set, these are used instead
of the default OTLP `BatchSpanProcessor`. To also export over OTLP alongside
them, additionally set `exportConfig` — this appends a `BatchSpanProcessor`
(tuned by `batchProcessorConfig`). When `exportConfig` is omitted, no OTLP
exporter is added and `batchProcessorConfig` has no effect.

#### contextManager

Manager to use to propagate context across different call stacks. It is ignored
when `setGlobals` is `false`.

#### propagators

Propagators to use to carry information to other services (like backend
services).

#### sampler

Sampler to be used by traces to resolve if the Spans should be recorded or not.

## Sessions

Sessions correlate multiple traces, events and logs that happen within a given
time period. The `@opentelemetry/browser-sdk/session` subpath provides a default
implementation for managing them.

```javascript
import { startBrowserSdk } from '@opentelemetry/browser-sdk';
import {
  createDefaultSessionIdGenerator,
  createLocalStorageSessionStore,
  createSessionLogRecordProcessor,
  createSessionManager,
  createSessionSpanProcessor,
} from '@opentelemetry/browser-sdk/session';

// session manager
const sessionManager = createSessionManager({
  sessionIdGenerator: createDefaultSessionIdGenerator(),
  sessionStore: createLocalStorageSessionStore(),
  maxDuration: 4 * 60 * 60, // 4 hours
  inactivityTimeout: 30 * 60, // 30 minutes
});

// restore or start the session
await sessionManager.start();

startBrowserSdk({
  serviceName: 'my-service',
  traces: {
    processors: [createSessionSpanProcessor(sessionManager)],
  },
  logs: {
    processors: [createSessionLogRecordProcessor(sessionManager)],
  },
});
```

**Session processors must be registered before the export processors.** See
[Session
Management](../../docs/session-management.md)
for lifecycle details, the full configuration reference, observing sessions,
custom `SessionStore`/`SessionIdGenerator` implementations, and known
limitations.

## Useful links

- For more information on OpenTelemetry, visit: <https://opentelemetry.io/>
- For more about OpenTelemetry JavaScript:
  <https://github.com/open-telemetry/opentelemetry-js>
- For more about OpenTelemetry for Browser:
  <https://github.com/open-telemetry/opentelemetry-browser>
- For help or feedback on this project, join us in
  [GitHub Discussions][discussions-url]

## License

Apache 2.0 — see [LICENSE][license-url].

[discussions-url]:
  https://github.com/open-telemetry/opentelemetry-browser/discussions
[license-url]:
  https://github.com/open-telemetry/opentelemetry-browser/blob/main/LICENSE
[license-image]:
  https://img.shields.io/badge/license-Apache_2.0-green.svg?style=flat
[npm-url]: https://www.npmjs.com/package/@opentelemetry/browser
[npm-img]: https://badge.fury.io/js/%40opentelemetry%2Fbrowser.svg
