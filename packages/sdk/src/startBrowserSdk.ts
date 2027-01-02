/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { DiagLogLevel, diag } from '@opentelemetry/api';
import type {
  Instrumentation,
  InstrumentationDeps,
} from '@opentelemetry/browser-api';
import { INVALID_CONFIG_SDK } from './core/constants.ts';
import { setSdkLogger } from './core/diag.ts';
import { parseExportUrl } from './core/exportUrl.ts';
import { createResource } from './core/resource.ts';
import type {
  ExportConfig,
  LogsConfig,
  LogsSdk,
  RemoveCommonProps,
  RootConfig,
  RootExportConfig,
  TracesConfig,
  TracesSdk,
  WebSdk,
} from './core/types.ts';
import { startLogsSdk } from './logs/startLogsSdk.ts';
import { startTracesSdk } from './traces/startTracesSdk.ts';

/**
 * Concrete view of the config used inside `startSdk`. It is structurally a
 * superset of `RootConfig & ExtractConfigs<T>` for any `T`, so the returned
 * function stays assignable to the precise, factory-derived public type while
 * the body can read each signal's config without casting.
 */
type CombinedConfig = RootConfig & {
  logs?: RemoveCommonProps<LogsConfig>;
  traces?: RemoveCommonProps<TracesConfig>;
};

// A signal config with the root options that are pushed down to it.
type SignalConfig<T> = RemoveCommonProps<T> &
  Pick<RootConfig, 'logLevel' | 'setGlobals'>;

const DEFAULT_CONFIG: RootConfig = {
  enabled: true,
  setGlobals: true,
  logLevel: 'INFO',
};

function isInstrumentation(value: unknown): value is Instrumentation {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Partial<Instrumentation>).enable === 'function' &&
    typeof (value as Partial<Instrumentation>).disable === 'function'
  );
}

// Checked once at start, so a bad entry such as a class passed instead of an
// instance logs one error, not one per enable() and disable().
function filterInstrumentations(
  instrumentations: readonly unknown[],
): Instrumentation[] {
  return instrumentations.filter(
    (instrumentation, index): instrumentation is Instrumentation => {
      if (isInstrumentation(instrumentation)) {
        return true;
      }
      diag.error(
        `instrumentations[${index}] is not an instrumentation; skipped`,
      );
      return false;
    },
  );
}

// Adds the root headers to a signal's export config. Header names are case
// insensitive, so a root header is dropped when the signal sets the same name
// in any case. Returns a new object, so the caller's config is not modified.
function withRootHeaders(
  exportConfig: ExportConfig | undefined,
  rootExportConfig: RootExportConfig | undefined,
): ExportConfig | undefined {
  const rootHeaders = rootExportConfig?.headers;
  if (!exportConfig || !rootHeaders) {
    return exportConfig;
  }
  const signalHeaders = exportConfig.headers ?? {};
  const signalNames = new Set(
    Object.keys(signalHeaders).map((name) => name.toLowerCase()),
  );
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(rootHeaders)) {
    if (!signalNames.has(name.toLowerCase())) {
      headers[name] = value;
    }
  }
  return { ...exportConfig, headers: { ...headers, ...signalHeaders } };
}

// One instance that throws must not stop the SDK from reaching the others.
function forEachInstrumentation(
  instrumentations: Instrumentation[],
  action: 'enable' | 'disable',
  call: (instrumentation: Instrumentation) => void,
): void {
  for (const instrumentation of instrumentations) {
    try {
      call(instrumentation);
    } catch (error) {
      diag.error(
        `Failed to ${action} instrumentation ${instrumentation.instrumentationName}`,
        error,
      );
    }
  }
}

/**
 * Combination of all singal SDKs into one. A shorthand for users to
 * start with all signals allowing them to pass some global configuration
 * options.
 */
export function startBrowserSdk(config: CombinedConfig): WebSdk {
  // Check the global config and set defaults
  const rootConfig = Object.assign({}, DEFAULT_CONFIG, config) as RootConfig;

  // Set the logger
  setSdkLogger(rootConfig?.logLevel);

  const sdks: (TracesSdk | LogsSdk)[] = [];
  let logsSdk: LogsSdk | undefined;
  let tracesSdk: TracesSdk | undefined;
  // Exporters in custom processors are unknown here, so their URLs are not
  // included.
  const exportUrls: string[] = [];

  // Resolve each signal's config once so it can be validated here and reused
  // when starting the signals below. Copies, so the root options pushed down
  // below never change the caller's objects. A signal that is not given does
  // not start.
  const logsConfig: SignalConfig<LogsConfig> | undefined = config.logs && {
    ...config.logs,
  };
  const tracesConfig: SignalConfig<TracesConfig> | undefined =
    config.traces && { ...config.traces };
  if (!logsConfig && !tracesConfig) {
    diag.error("No signal configured. Browser SDK won't start");
    return INVALID_CONFIG_SDK;
  }
  // At DEBUG and louder the signal SDKs add a console exporter, so a signal
  // without an export URL or processors still starts.
  const hasConsoleExporter =
    rootConfig.logLevel !== undefined &&
    DiagLogLevel[rootConfig.logLevel] >= DiagLogLevel.DEBUG;
  const signalConfigs: [string, SignalConfig<LogsConfig | TracesConfig>][] = [];
  if (logsConfig) {
    signalConfigs.push(['Logs SDK', logsConfig]);
  }
  if (tracesConfig) {
    signalConfigs.push(['Traces SDK', tracesConfig]);
  }
  // Validate every signal before starting any signal SDK, so an invalid
  // config cannot leave one signal exporting while the other refuses to
  // start. A started signal has also set the API globals, which cannot be
  // replaced by a later, corrected start.
  for (const [scope, signalConfig] of signalConfigs) {
    const { exportConfig, processors } = signalConfig;
    // An empty `url` is a mistake, usually an unset env var, so it fails too.
    if (exportConfig?.url !== undefined) {
      const url = parseExportUrl(exportConfig.url, scope);
      if (!url) {
        return INVALID_CONFIG_SDK;
      }
      // The signal SDK adds an OTLP exporter for this URL. `href` is the form
      // the browser reports for the request, except that Safari leaves a
      // fragment out of it while other browsers keep it. A fragment is never
      // sent, so export without it and the name matches everywhere.
      url.hash = '';
      signalConfig.exportConfig = { ...exportConfig, url: url.href };
      exportUrls.push(url.href);
    } else if (!processors?.length && !hasConsoleExporter) {
      // The signal SDK would refuse to start with nothing to process
      diag.error(
        `No export URL or processors configured for the ${scope}. Browser SDK won't start`,
      );
      return INVALID_CONFIG_SDK;
    }
  }

  const resource = createResource(rootConfig, config.resourceDetectors);

  // Start logs if configured
  if (logsConfig) {
    // Set the logLevel
    logsConfig.logLevel = rootConfig.logLevel;
    logsConfig.setGlobals = rootConfig.setGlobals;

    // Propagate the root batch config only when the signal has no custom
    // processors. A signal with its own processors manages its own exporter.
    if (!logsConfig.processors && !logsConfig.batchProcessorConfig) {
      logsConfig.batchProcessorConfig = rootConfig.batchProcessorConfig || {};
    }
    logsConfig.exportConfig = withRootHeaders(
      logsConfig.exportConfig,
      rootConfig.exportConfig,
    );
    logsSdk = startLogsSdk({ ...logsConfig, resource });
    sdks.push(logsSdk);
  }

  // Start traces if configured
  if (tracesConfig) {
    // Set the logLevel
    tracesConfig.logLevel = rootConfig.logLevel;
    tracesConfig.setGlobals = rootConfig.setGlobals;

    // Propagate the root batch config only when the signal has no custom
    // processors. A signal with its own processors manages its own exporter.
    if (!tracesConfig.processors && !tracesConfig.batchProcessorConfig) {
      tracesConfig.batchProcessorConfig = rootConfig.batchProcessorConfig || {};
    }
    tracesConfig.exportConfig = withRootHeaders(
      tracesConfig.exportConfig,
      rootConfig.exportConfig,
    );
    tracesSdk = startTracesSdk({ ...tracesConfig, resource });
    sdks.push(tracesSdk);
  }

  const instrumentations = filterInstrumentations(
    rootConfig.instrumentations ?? [],
  );
  // The same object on every enable(), because an instance keeps the deps
  // from its first enable() for its whole life.
  const deps: InstrumentationDeps = {
    tracerProvider: tracesSdk?.tracerProvider,
    loggerProvider: logsSdk?.loggerProvider,
    propagator: tracesSdk?.propagator,
    exportUrls,
  };
  let isShutdown = false;

  const sdk: WebSdk = {
    resource,
    enable() {
      if (isShutdown) {
        return;
      }
      forEachInstrumentation(instrumentations, 'enable', (i) => i.enable(deps));
    },
    disable() {
      if (isShutdown) {
        return;
      }
      forEachInstrumentation(instrumentations, 'disable', (i) => i.disable());
    },
    shutdown() {
      sdk.disable();
      isShutdown = true;
      return Promise.allSettled(sdks.map((s) => s.shutdown())).then(
        (results) => {
          const errors = [];
          for (const res of results) {
            if (res.status === 'rejected') {
              errors.push(res.reason);
            }
          }
          if (errors.length > 0) {
            throw new Error(
              `Shutdown process failed. Reason: ${errors.join(', ')}`,
            );
          }
        },
      );
    },
  };

  if (rootConfig.enabled !== false) {
    sdk.enable();
  }

  return sdk;
}

export type QuickStartConfig = Pick<
  RootConfig,
  | 'enabled'
  | 'logLevel'
  | 'serviceName'
  | 'serviceVersion'
  | 'instrumentations'
  | 'resourceDetectors'
> & {
  /**
   * Base URL of the collector's OTLP/HTTP endpoint. Logs are sent to
   * `v1/logs` and traces to `v1/traces` under its path, and its query is
   * kept: `https://collector.example.com/otlp?tenant=a` sends logs to
   * `https://collector.example.com/otlp/v1/logs?tenant=a`.
   */
  exportBaseUrl: string;
  /**
   * Headers to be added to each traces/logs export request.
   * This is the place to add API keys or similar.
   */
  exportHeaders?: Record<string, string>;
};

/**
 * This function does the same as `startBrowserSdk` but requiring
 * a much simpler configuration object.
 */
export function quickStartBrowserSdk(config: QuickStartConfig) {
  // Set before validating, so the error for an invalid URL is printed
  setSdkLogger(config.logLevel);
  const baseUrl = parseExportUrl(config.exportBaseUrl);
  if (!baseUrl) {
    return INVALID_CONFIG_SDK;
  }

  const sdkConfig: Parameters<typeof startBrowserSdk>[0] = {
    enabled: config.enabled,
    logLevel: config.logLevel,
    serviceName: config.serviceName,
    serviceVersion: config.serviceVersion,
    instrumentations: config.instrumentations,
    resourceDetectors: config.resourceDetectors,
    exportConfig: { headers: config.exportHeaders },
    // Explicit export configuration enables the Batch processors
    logs: { exportConfig: { url: signalUrl(baseUrl, 'v1/logs') } },
    traces: { exportConfig: { url: signalUrl(baseUrl, 'v1/traces') } },
  };

  return startBrowserSdk(sdkConfig);
}

// Appends the signal path to the base URL's path, as the OTLP exporter spec
// does with a base endpoint, so a path prefix such as a proxy route is kept.
// Not `new URL(signalPath, baseUrl)`, which would drop the base URL's query.
// https://opentelemetry.io/docs/specs/otel/protocol/exporter/#endpoint-urls-for-otlphttp
function signalUrl(baseUrl: URL, signalPath: string): string {
  const url = new URL(baseUrl.href);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${signalPath}`;
  return url.href;
}
