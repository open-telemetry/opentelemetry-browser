/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, logs, propagation, trace } from '@opentelemetry/api';
import { ResourceTimingInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/resource-timing';
import type { WebSdk } from '@opentelemetry/browser-sdk';
import { startBrowserSdk } from '@opentelemetry/browser-sdk';
import { ATTR_URL_FULL } from '@opentelemetry/semantic-conventions';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockServer } from '../../utils/mock-server.ts';
import {
  COLLECTOR_URL,
  collector,
  LOGS_COLLECTOR_URL,
} from '../../utils/test-collector.ts';
import type { TestSdkHandle } from '../../utils/test-otel-setup.ts';
import { testSdkSetup } from '../../utils/test-otel-setup.ts';

const APP_URL = new URL('/e2e/export-loop/app', location.href).href;

const resourceTimingUrls = () =>
  collector
    .getLogs()
    .filter((l) => l.eventName === 'browser.resource_timing')
    .map(
      (l) =>
        l.attributes.find((a) => a.key === ATTR_URL_FULL)?.value.stringValue,
    );

// Only fetch entries: export requests are fetches, and the other entries
// buffered by the test page do not matter here.
const createResourceTiming = () =>
  new ResourceTimingInstrumentation({ initiatorTypes: ['fetch'] });

// Emits a log record so the SDK sends an export request.
const triggerExport = () =>
  logs.getLogger('e2e-export-loop').emit({ eventName: 'e2e.trigger' });

describe('export requests and resource timing', () => {
  let shutdown: (() => Promise<void>) | undefined;

  beforeEach(() => {
    mockServer.use(
      http.get('/e2e/export-loop/app', () => HttpResponse.json({ ok: true })),
    );
  });

  afterEach(async () => {
    await shutdown?.();
    shutdown = undefined;
  });

  it("does not report the requests of the SDK's own exporters", async () => {
    const sdk: WebSdk = startBrowserSdk({
      batchProcessorConfig: { scheduledDelayMillis: 50 },
      logs: { exportConfig: { url: LOGS_COLLECTOR_URL } },
      traces: { exportConfig: { url: COLLECTOR_URL } },
      instrumentations: [createResourceTiming()],
    });
    shutdown = async () => {
      await sdk.shutdown();
      logs.disable();
      trace.disable();
      context.disable();
      propagation.disable();
    };

    triggerExport();
    await fetch(APP_URL);

    // The app request is reported, so the instrumentation is running.
    await vi.waitFor(() => expect(resourceTimingUrls()).toContain(APP_URL), {
      timeout: 3000,
    });
    // Several export cycles: a loop would have reported an export by now.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const urls = resourceTimingUrls();
    expect(urls).not.toContain(LOGS_COLLECTOR_URL);
    expect(urls).not.toContain(COLLECTOR_URL);
  });

  it('still reports the requests of an exporter in a custom processor', async () => {
    // The control case: the SDK does not know this exporter, so only
    // `ignoreUrls` can skip its requests.
    const handle: TestSdkHandle = testSdkSetup([createResourceTiming()]);
    shutdown = handle.shutdown;

    triggerExport();

    await vi.waitFor(
      () => expect(resourceTimingUrls()).toContain(LOGS_COLLECTOR_URL),
      { timeout: 3000 },
    );
  });
});
