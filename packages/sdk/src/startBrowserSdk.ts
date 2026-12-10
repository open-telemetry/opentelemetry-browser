/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag } from '@opentelemetry/api';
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

const DEFAULT_OTLP_ENDPOINT = 'http://localhost:4318';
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

// Adds the URL the signal's own OTLP exporter sends to, in the `URL.href` form
// the browser reports for the request. A signal SDK adds that exporter only
// when its export URL is a string, and does not start when the URL is invalid.
function addOwnExportUrl({
  exportUrls,
  signalSdk,
  exportConfig,
}: {
  exportUrls: string[];
  signalSdk: LogsSdk | TracesSdk;
  exportConfig: ExportConfig | undefined;
}): void {
  const url = exportConfig?.url;
  if (!signalSdk.invalidConfig && typeof url === 'string') {
    exportUrls.push(new URL(url).href);
  }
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

  // Export
  rootConfig.exportConfig = {
    url: DEFAULT_OTLP_ENDPOINT,
    ...rootConfig.exportConfig,
  };

  const sdks: (TracesSdk | LogsSdk)[] = [];
  let logsSdk: LogsSdk | undefined;
  let tracesSdk: TracesSdk | undefined;
  // Exporters in custom processors are unknown here, so their URLs are not
  // included.
  const exportUrls: string[] = [];

  // Validate every export URL before starting any signal SDK, so an invalid
  // URL cannot leave one signal exporting while the other refuses to start.
  // `??` and not `||`: an empty `url` is a mistake, usually an unset env var,
  // so it must fail loudly instead of falling back to the local collector
  const endpointUrl = parseExportUrl(
    rootConfig.exportConfig?.url ?? DEFAULT_OTLP_ENDPOINT,
  );
  if (!endpointUrl) {
    return INVALID_CONFIG_SDK;
  }
  // Resolve each signal's config once so it can be validated here and reused
  // when starting the signals below. Copies, so the root options pushed down
  // below never change the caller's objects.
  const logsConfig: SignalConfig<LogsConfig> = { ...config?.logs };
  const tracesConfig: SignalConfig<TracesConfig> = { ...config?.traces };
  const signalExportUrls: [string, string | undefined][] = [
    ['Logs SDK', logsConfig.exportConfig?.url],
    ['Traces SDK', tracesConfig.exportConfig?.url],
  ];
  for (const [scope, signalUrl] of signalExportUrls) {
    // Only bail out when a signal explicitly sets an invalid URL. An unset
    // signal URL inherits the (already validated) root endpoint, so it must
    // not block the SDK from starting.
    if (signalUrl && !parseExportUrl(signalUrl, scope)) {
      return INVALID_CONFIG_SDK;
    }
  }

  const resource = createResource(rootConfig, config.resourceDetectors);

  // Start logs if configured
  if (logsConfig) {
    const isGenericEndpoint = !logsConfig.exportConfig?.url;

    // Set the logLevel
    logsConfig.logLevel = rootConfig.logLevel;
    logsConfig.setGlobals = rootConfig.setGlobals;

    // Propagate root configs to the signal only when it has no custom
    // processors. A signal with its own processors manages its own exporter,
    // so the root exportConfig / batchProcessorConfig are not pushed down —
    // the signal's own exportConfig, if any, is still honored downstream.
    if (!logsConfig.processors) {
      if (!logsConfig.batchProcessorConfig) {
        logsConfig.batchProcessorConfig = rootConfig.batchProcessorConfig || {};
      }
      if (!logsConfig.exportConfig) {
        logsConfig.exportConfig = rootConfig.exportConfig || {};
      }
    }

    // Set the path if endpoint comes from general config
    if (isGenericEndpoint && logsConfig.exportConfig) {
      endpointUrl.pathname = '/v1/logs';
      // A new object: the signals can share one exportConfig, so setting the
      // URL on it would send the other signal to this path too.
      logsConfig.exportConfig = {
        ...logsConfig.exportConfig,
        url: endpointUrl.href,
      };
    }
    logsSdk = startLogsSdk({ ...logsConfig, resource });
    sdks.push(logsSdk);
    // Read now: the signals can share one exportConfig object, and traces
    // sets its URL below.
    addOwnExportUrl({
      exportUrls,
      signalSdk: logsSdk,
      exportConfig: logsConfig.exportConfig,
    });
  }

  // Start traces if configured
  if (tracesConfig) {
    const isGenericEndpoint = !tracesConfig.exportConfig?.url;

    // Set the logLevel
    tracesConfig.logLevel = rootConfig.logLevel;
    tracesConfig.setGlobals = rootConfig.setGlobals;

    // Propagate root configs to the signal only when it has no custom
    // processors. A signal with its own processors manages its own exporter,
    // so the root exportConfig / batchProcessorConfig are not pushed down —
    // the signal's own exportConfig, if any, is still honored downstream.
    if (!tracesConfig.processors) {
      if (!tracesConfig.batchProcessorConfig) {
        tracesConfig.batchProcessorConfig =
          rootConfig.batchProcessorConfig || {};
      }
      if (!tracesConfig.exportConfig) {
        tracesConfig.exportConfig = rootConfig.exportConfig || {};
      }
    }

    // Set the path if endpoint comes from general config
    if (isGenericEndpoint && tracesConfig.exportConfig) {
      endpointUrl.pathname = '/v1/traces';
      tracesConfig.exportConfig = {
        ...tracesConfig.exportConfig,
        url: endpointUrl.href,
      };
    }
    tracesSdk = startTracesSdk({ ...tracesConfig, resource });
    sdks.push(tracesSdk);
    addOwnExportUrl({
      exportUrls,
      signalSdk: tracesSdk,
      exportConfig: tracesConfig.exportConfig,
    });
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
   * Target URL for the SDK to send traces and logs.
   */
  exportUrl: string;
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
  const sdkConfig: Parameters<typeof startBrowserSdk>[0] = {
    enabled: config.enabled,
    logLevel: config.logLevel,
    serviceName: config.serviceName,
    serviceVersion: config.serviceVersion,
    instrumentations: config.instrumentations,
    resourceDetectors: config.resourceDetectors,
    // Explicit export configuration enables the Batch processors
    exportConfig: {
      url: config.exportUrl,
      headers: config.exportHeaders,
    },
  };

  return startBrowserSdk(sdkConfig);
}
