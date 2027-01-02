/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  Attributes,
  ContextManager,
  DiagLogLevel,
  LoggerProvider,
  TextMapPropagator,
  TracerProvider,
} from '@opentelemetry/api';
import type { Instrumentation } from '@opentelemetry/browser-api';
import type { Resource, ResourceDetector } from '@opentelemetry/resources';
import type {
  LogRecordLimits,
  LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import type {
  Sampler,
  SpanLimits,
  SpanProcessor,
} from '@opentelemetry/sdk-trace';

/**
 * Export configuration of a signal.
 */
export interface ExportConfig {
  /**
   * The full URL to send the signal's data to, used as is, for example
   * `https://collector.example.com/v1/traces`. A fragment is dropped, as it is
   * never sent. Without it, the SDK adds no OTLP exporter for the signal.
   *
   * @defaultValue undefined
   */
  url?: string;
  /**
   * Headers to be sent in each export request.
   *
   * @defaultValue undefined
   */
  headers?: Record<string, string>;
}

/**
 * Export configuration shared by all signals in `startBrowserSdk`. Each signal
 * sets its own URL in its `exportConfig`.
 */
export interface RootExportConfig {
  /**
   * Headers sent with every signal's export requests. When a signal's
   * `exportConfig.headers` sets the same header name, in any case, the
   * signal's value is used.
   *
   * @defaultValue undefined
   */
  headers?: Record<string, string>;
}

/**
 * Batch processor configuration. Can be used globally or per signal
 */
export interface BatchProcessorConfig {
  /**
   * Delay interval (in milliseconds) between two consecutive exports.
   * Default values depend on where this config is defined:
   * - logs: 1000
   * - traces: 5000
   */
  scheduledDelayMillis?: number;
  /**
   * Maximum allowed time (in milliseconds) to export data.
   *
   * @defaultValue 30000
   */
  exportTimeoutMillis?: number;
  /**
   * Maximum queue size.
   *
   * @defaultValue 2048
   */
  maxQueueSize?: number;
  /**
   * Maximum batch size.
   *
   * @defaultValue 512
   */
  maxExportBatchSize?: number;
}

/**
 * The common configuration properties regardles of the SDK being
 * started. Any signal SDK should accept it and when SDKs are combined
 * these properties belong to the root configuration and not to
 * the sginal specific config.
 */
export interface CommonConfig {
  /**
   * Set `setGlobals: false` to keep the SDK from setting the global tracer
   * provider, logger provider, propagator and context manager. Use it when
   * another SDK on the page owns the globals. With `startBrowserSdk`, the
   * instrumentations still get this SDK's providers and propagator.
   *
   * @defaultValue true
   */
  setGlobals?: boolean;
  /**
   * Log level for SDK's internal logger
   *
   * @defaultValue DiagLogLevel.INFO
   */
  logLevel?: keyof typeof DiagLogLevel;
  /**
   * Sets the value of the `service.name` resource attribute
   *
   * @defaultValue "unknown_service"
   */
  serviceName?: string;
  /**
   * Sets the value of the `service.version` resource attribute
   *
   * @defaultValue undefined
   */
  serviceVersion?: string;
  /**
   * The resource attributes related to the telemetry being exported
   *
   * @defaultValue undefined
   */
  resourceAttributes?: Attributes;
}

/**
 * Common configuration of the signal SDKs. A pre-built `resource` is used
 * unchanged, so it cannot be combined with `serviceName`, `serviceVersion` or
 * `resourceAttributes`. Pass the same resource to `startLogsSdk` and
 * `startTracesSdk` to share it.
 */
type SignalCommonConfig = CommonConfig &
  (
    | { resource?: undefined }
    | {
        resource: Resource;
        serviceName?: never;
        serviceVersion?: never;
        resourceAttributes?: never;
      }
  );

/**
 * Utility functions to extract the configurations from the factory
 * functions and remove the common properties (which will be already
 * available at the config root)
 */
export type RemoveCommonProps<T> = Omit<T, keyof CommonConfig | 'resource'>;

/**
 * Root configuration options when SDKs are combined into a single
 * one. This type is enhanced
 * by the `combineSdks` function by adding a key for each
 * signal used (logs, traces). Do not add a "logs" or "traces" key
 * here to avoid type collision.
 */
export type RootConfig = CommonConfig & {
  /**
   * Resource detectors to run once for all signals. Later detectors take
   * precedence over earlier ones. Explicit resource attributes take precedence
   * over detected attributes.
   * Startup does not wait for asynchronous resource attributes.
   *
   * @defaultValue undefined
   */
  resourceDetectors?: ResourceDetector[];
  /**
   * Set `enabled: false` to start the SDK without enabling the
   * instrumentations, for example until the user gives consent. Call
   * `sdk.enable()` later to enable them. The providers and exporters run in
   * both cases, so manual spans and logs are still recorded and exported.
   *
   * @defaultValue true
   */
  enabled?: boolean;
  /**
   * The instrumentations that the SDK enables with its own providers and
   * propagator.
   *
   * @defaultValue undefined
   */
  instrumentations?: Instrumentation[];
  /**
   * Configuration for processors. If defined it will be applied to
   * `BatchSpanProcessor` and `BatchLogRecordProcessor` unless signal
   * specific configuration is set for the signal.
   */
  batchProcessorConfig?: BatchProcessorConfig;
  /**
   * Export configuration shared by all signals. Set each signal's URL in
   * `logs.exportConfig.url` and `traces.exportConfig.url`.
   */
  exportConfig?: RootExportConfig;
  // TODO: to be discussed in Browser SIG
  // Basic options that could translate to more complex ones
  // in specific signals like
  // 1. `sampleRate` becomes a TraceIdRatioBasedSampler for traces
  //    and maybe somethign else for other signals??? (sampling logs?)
  // sampleRate?: number;
};

export type LogsConfig = SignalCommonConfig & {
  /**
   * Configuration for the LogRecord processor.
   */
  batchProcessorConfig?: BatchProcessorConfig;
  /**
   * Configuration for the LogRecord exporter.
   */
  exportConfig?: ExportConfig;
  /**
   * Limits for each LogRecord.
   */
  logRecordLimits?: LogRecordLimits;
  /**
   * List of LogRecordProcessor for the logger provider. When set, these are
   * used instead of the default OTLP `BatchLogRecordProcessor`. To also export
   * over OTLP alongside them, additionally set `exportConfig` — this appends a
   * `BatchLogRecordProcessor` (tuned by `batchProcessorConfig`). When
   * `exportConfig` is omitted, no OTLP exporter is added and
   * `batchProcessorConfig` has no effect.
   */
  processors?: LogRecordProcessor[];
};

export type TracesConfig = SignalCommonConfig & {
  // Context and Propagation
  /**
   * Manager use to carry context accross function boundaries. Ignored when
   * `setGlobals` is `false`.
   *
   * @defaultValue undefined
   */
  contextManager?: ContextManager;
  /**
   * List of propagators to use when `propagation.inject` and `propagation.extract`
   * is called (by instrumentations or user code).
   *
   * @defaultValue undefined
   */
  propagators?: TextMapPropagator[];
  /**
   * Sampler to be used by tracer to decide if a Span os sampled or not.
   *
   * @defaultValue undefined
   */
  sampler?: Sampler;
  /**
   * Configuration for the Span processor. Setting this
   * config will enable a `BatchSpanProcessor` whith an exporter
   * that has the default configuration or the one set in `exportConfig`
   * option.
   */
  batchProcessorConfig?: BatchProcessorConfig;
  /**
   * Configuration for the Span exporter. Setting this
   * config will enable a `BatchSpanProcessor` whith the default
   * options for batch and queue size and export schedule and timeouts
   * unless the `batchProcessorConfig` option is set.
   */
  exportConfig?: ExportConfig;
  /**
   * Limits for each Span.
   */
  spanLimits?: SpanLimits;
  /**
   * List of SpanProcessor for the tracer provider. When set, these are used
   * instead of the default OTLP `BatchSpanProcessor`. To also export over OTLP
   * alongside them, additionally set `exportConfig` — this appends a
   * `BatchSpanProcessor` (tuned by `batchProcessorConfig`). When `exportConfig`
   * is omitted, no OTLP exporter is added and `batchProcessorConfig` has no
   * effect.
   *
   * @defaultValue undefined
   */
  processors?: SpanProcessor[];
};

export interface WebSdk {
  /** The shared resource. `undefined` when the configuration is invalid. */
  resource?: Resource;
  /**
   * `true` when the SDK refused to start because its configuration is invalid
   * — e.g. a malformed export URL or no usable processors. Left `undefined` on
   * a started SDK. Callers can check this to surface a misconfiguration,
   * e.g. `if (sdk.invalidConfig) { throw ... }`.
   */
  invalidConfig?: boolean;
  /**
   * Enables every instrumentation with the SDK's providers and propagator.
   * Does nothing after `shutdown()`.
   */
  enable(): void;
  /**
   * Disables every instrumentation. Data that was already recorded is still
   * exported. Does nothing after `shutdown()`.
   */
  disable(): void;
  /**
   * Disables every instrumentation, then shuts down the providers.
   */
  shutdown(): Promise<void>;
}

/**
 * The result of `startTracesSdk`.
 */
export interface TracesSdk {
  /** The resource. `undefined` when the configuration is invalid. */
  resource?: Resource;
  /** `true` when the SDK refused to start because its configuration is invalid. */
  invalidConfig?: boolean;
  /** The tracer provider. `undefined` when the configuration is invalid. */
  tracerProvider?: TracerProvider;
  /** The propagator. `undefined` when the configuration is invalid. */
  propagator?: TextMapPropagator;
  /** Flushes and shuts down the tracer provider. */
  shutdown(): Promise<void>;
}

/**
 * The result of `startLogsSdk`.
 */
export interface LogsSdk {
  /** The resource. `undefined` when the configuration is invalid. */
  resource?: Resource;
  /** `true` when the SDK refused to start because its configuration is invalid. */
  invalidConfig?: boolean;
  /** The logger provider. `undefined` when the configuration is invalid. */
  loggerProvider?: LoggerProvider;
  /** Flushes and shuts down the logger provider. */
  shutdown(): Promise<void>;
}
