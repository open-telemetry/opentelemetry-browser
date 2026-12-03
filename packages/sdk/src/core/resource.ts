/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag } from '@opentelemetry/api';
import type { Resource, ResourceDetector } from '@opentelemetry/resources';
import {
  defaultResource,
  detectResources,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import type { CommonConfig } from './types.ts';

export function createResource(
  config?: CommonConfig & { resource?: Resource },
  detectors?: ResourceDetector[],
): Resource {
  // Types already reject these combinations, warn for untyped callers
  if (config?.resource) {
    if (
      detectors?.length ||
      config.resourceAttributes ||
      config.serviceName ||
      config.serviceVersion
    ) {
      diag.warn(
        'A resource was provided. resourceDetectors, resourceAttributes, serviceName and serviceVersion are ignored.',
      );
    }
    return config.resource;
  }

  const attributes = { ...config?.resourceAttributes };
  if (config?.serviceName) {
    attributes['service.name'] = config.serviceName;
  }
  if (config?.serviceVersion) {
    attributes['service.version'] = config.serviceVersion;
  }

  return defaultResource()
    .merge(detectResources({ detectors }))
    .merge(resourceFromAttributes(attributes));
}
