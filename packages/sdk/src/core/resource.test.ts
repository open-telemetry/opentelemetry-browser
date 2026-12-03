/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag } from '@opentelemetry/api';
import {
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { describe, expect, it, vi } from 'vitest';
import { createResource } from './resource.ts';

describe('createResource', () => {
  it('uses the default resource without browser detection', () => {
    expect(createResource().attributes).toEqual(defaultResource().attributes);
  });

  it('merges detectors in order and lets explicit attributes override detection', () => {
    const first = {
      detect: vi.fn(() => ({
        attributes: {
          'service.name': 'detected-service',
          'service.version': 'detected-version',
          'browser.language': 'en-US',
          'browser.mobile': false,
          'detector.order': 'first',
        },
      })),
    };
    const second = {
      detect: vi.fn(() => ({
        attributes: {
          'browser.language': 'fr-FR',
          'detector.order': 'second',
        },
      })),
    };

    const resource = createResource(
      { resourceAttributes: { 'browser.language': 'de-DE' } },
      [first, second],
    );

    expect(first.detect).toHaveBeenCalledOnce();
    expect(second.detect).toHaveBeenCalledOnce();
    expect(resource.attributes).toMatchObject({
      'service.name': 'detected-service',
      'service.version': 'detected-version',
      'browser.language': 'de-DE',
      'browser.mobile': false,
      'detector.order': 'second',
    });
  });

  it('sets service name and version without changing configured attributes', () => {
    const resourceAttributes = Object.freeze({
      'service.name': 'attribute-service',
      'service.version': 'attribute-version',
    });

    const resource = createResource({
      serviceName: 'my-service',
      serviceVersion: '1.0.0',
      resourceAttributes,
    });

    expect(resource.attributes).toMatchObject({
      'service.name': 'my-service',
      'service.version': '1.0.0',
    });
    expect(resourceAttributes).toEqual({
      'service.name': 'attribute-service',
      'service.version': 'attribute-version',
    });
  });

  it('uses a supplied resource unchanged without running detectors', () => {
    const resource = resourceFromAttributes(
      { 'service.name': 'shared-service' },
      { schemaUrl: 'https://opentelemetry.io/schemas/1.43.0' },
    );
    const detector = { detect: vi.fn() };
    const diagWarnSpy = vi.spyOn(diag, 'warn');

    expect(
      createResource(
        {
          resource,
          serviceName: 'ignored-service',
          resourceAttributes: { 'browser.language': 'ignored' },
        },
        [detector],
      ),
    ).toBe(resource);
    expect(detector.detect).not.toHaveBeenCalled();
    expect(diagWarnSpy).toHaveBeenCalledWith(
      'A resource was provided. resourceDetectors, resourceAttributes, serviceName and serviceVersion are ignored.',
    );
    diagWarnSpy.mockRestore();
  });

  it('does not warn when only a resource is supplied', () => {
    const resource = resourceFromAttributes({ 'service.name': 'shared' });
    const diagWarnSpy = vi.spyOn(diag, 'warn');

    expect(createResource({ resource }, [])).toBe(resource);
    expect(diagWarnSpy).not.toHaveBeenCalled();
    diagWarnSpy.mockRestore();
  });
});
