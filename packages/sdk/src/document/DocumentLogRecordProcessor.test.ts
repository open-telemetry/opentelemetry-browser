/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { describe, expect, it } from 'vitest';
import { DocumentLogRecordProcessor } from './DocumentLogRecordProcessor.ts';
import { LocationDocumentProvider } from './LocationDocumentProvider.ts';

const DOCUMENT_URL = 'https://example.com/checkout?step=2';

describe('DocumentLogRecordProcessor', () => {
  it('preserves and sanitizes a URL captured at click time', () => {
    const exporter = new InMemoryLogRecordExporter();
    const documentProvider = new LocationDocumentProvider({
      sanitizeUrl: (url) => url.replace(/token=[^&]+/, 'token=REDACTED'),
    });
    const provider = new LoggerProvider({
      processors: [
        new DocumentLogRecordProcessor(documentProvider),
        new SimpleLogRecordProcessor({ exporter }),
      ],
    });

    provider.getLogger('document-testing').emit({
      attributes: {
        'browser.document.url.full': 'https://example.com/before?token=secret',
      },
    });

    expect(
      exporter.getFinishedLogRecords()[0]?.attributes[
        'browser.document.url.full'
      ],
    ).toBe('https://example.com/before?token=REDACTED');
  });

  it('drops a captured URL when sanitization fails', () => {
    const exporter = new InMemoryLogRecordExporter();
    const documentProvider = new LocationDocumentProvider({
      sanitizeUrl: () => {
        throw new Error('redaction failed');
      },
    });
    const provider = new LoggerProvider({
      processors: [
        new DocumentLogRecordProcessor(documentProvider),
        new SimpleLogRecordProcessor({ exporter }),
      ],
    });

    provider.getLogger('document-testing').emit({
      attributes: {
        'browser.document.url.full': 'https://example.com/before?token=secret',
      },
    });

    expect(
      exporter.getFinishedLogRecords()[0]?.attributes[
        'browser.document.url.full'
      ],
    ).toBeUndefined();
  });

  it('adds browser.document.url.full attribute', () => {
    const expectedAttributes = {
      'browser.document.url.full': DOCUMENT_URL,
    };

    const documentProvider = {
      getDocumentUrl: () => DOCUMENT_URL,
    };

    const exporter = new InMemoryLogRecordExporter();
    const processor = new DocumentLogRecordProcessor(documentProvider);
    const provider = new LoggerProvider({
      processors: [processor, new SimpleLogRecordProcessor({ exporter })],
    });

    const logger = provider.getLogger('document-testing');
    logger.emit({ body: 'test-body' });

    const logRecord = exporter.getFinishedLogRecords()[0];
    expect(logRecord?.attributes).toEqual(expectedAttributes);
  });

  it('does not add the attribute when the document URL is unavailable', () => {
    const documentProvider = {
      getDocumentUrl: () => null,
    };

    const exporter = new InMemoryLogRecordExporter();
    const processor = new DocumentLogRecordProcessor(documentProvider);
    const provider = new LoggerProvider({
      processors: [processor, new SimpleLogRecordProcessor({ exporter })],
    });

    const logger = provider.getLogger('document-testing');
    logger.emit({ body: 'test-body' });

    const logRecord = exporter.getFinishedLogRecords()[0];
    expect(logRecord?.attributes).toEqual({});
  });

  it('does not add the attribute when there is no provider', () => {
    const exporter = new InMemoryLogRecordExporter();
    // biome-ignore lint/suspicious/noExplicitAny: testing missing provider
    const processor = new DocumentLogRecordProcessor(null as any);
    const provider = new LoggerProvider({
      processors: [processor, new SimpleLogRecordProcessor({ exporter })],
    });

    const logger = provider.getLogger('document-testing');
    logger.emit({ body: 'test-body' });

    const logRecord = exporter.getFinishedLogRecords()[0];
    expect(logRecord?.attributes).toEqual({});
  });

  it('captures the document URL at emit time', () => {
    let currentUrl = 'https://example.com/page-a';

    const documentProvider = {
      getDocumentUrl: () => currentUrl,
    };

    const exporter = new InMemoryLogRecordExporter();
    const processor = new DocumentLogRecordProcessor(documentProvider);
    const provider = new LoggerProvider({
      processors: [processor, new SimpleLogRecordProcessor({ exporter })],
    });

    const logger = provider.getLogger('document-testing');
    logger.emit({ body: 'on-page-a' });

    currentUrl = 'https://example.com/page-b';
    logger.emit({ body: 'on-page-b' });

    const logRecords = exporter.getFinishedLogRecords();
    expect(logRecords[0]?.attributes).toEqual({
      'browser.document.url.full': 'https://example.com/page-a',
    });
    expect(logRecords[1]?.attributes).toEqual({
      'browser.document.url.full': 'https://example.com/page-b',
    });
  });

  it('forceFlush is a no-op and does not throw error', async () => {
    const processor = new DocumentLogRecordProcessor({
      getDocumentUrl: () => null,
    });
    await expect(processor.forceFlush()).resolves.toBeUndefined();
  });

  it('shutdown is a no-op and does not throw error', async () => {
    const processor = new DocumentLogRecordProcessor({
      getDocumentUrl: () => null,
    });
    await expect(processor.shutdown()).resolves.toBeUndefined();
  });
});
