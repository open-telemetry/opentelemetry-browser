/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, expect, it } from 'vitest';
import {
  defaultSanitizeUrl,
  matchesUrl,
  parseUrl,
  sanitizeScriptUrls,
  serverPortFromUrl,
} from './url.ts';

describe('defaultSanitizeUrl', () => {
  it.each([
    'X-Amz-Signature',
    'X-Amz-Credential',
    'X-Amz-Security-Token',
    'sig',
    'X-Goog-Signature',
  ])('should redact the %s value of a signed URL', (param) => {
    expect(
      defaultSanitizeUrl(`https://example.test/file?${param}=abc&color=blue`),
    ).toBe(`https://example.test/file?${param}=REDACTED&color=blue`);
  });

  it.each([
    ['https://x.example/a?Token=t', 'https://x.example/a?Token=REDACTED'],
    [
      'https://x.example/a?x-amz-signature=s',
      'https://x.example/a?x-amz-signature=REDACTED',
    ],
    ['https://x.example/a?API_KEY=k', 'https://x.example/a?API_KEY=REDACTED'],
    [
      'https://x.example/a?Signature=s',
      'https://x.example/a?Signature=REDACTED',
    ],
    [
      'https://x.example/a?KEY=k&Session=s&normal=1#sec',
      'https://x.example/a?KEY=REDACTED&Session=REDACTED&normal=1#sec',
    ],
    ['/a?Token=t', '/a?Token=REDACTED'],
    ['/a?x-amz-signature=s', '/a?x-amz-signature=REDACTED'],
    ['/a?API_KEY=k', '/a?API_KEY=REDACTED'],
    ['/a?Signature=s', '/a?Signature=REDACTED'],
  ])(
    'should redact sensitive query params case-insensitively for %s',
    (input, expected) => {
      expect(defaultSanitizeUrl(input)).toBe(expected);
    },
  );

  it('should redact duplicate sensitive query params with different casing', () => {
    expect(
      defaultSanitizeUrl('https://x.example/a?Token=t1&token=t2&normal=1'),
    ).toBe('https://x.example/a?Token=REDACTED&token=REDACTED&normal=1');
  });

  it('should redact percent-encoded mixed-case sensitive query params', () => {
    expect(defaultSanitizeUrl('https://x.example/a?%54oken=t')).toBe(
      'https://x.example/a?Token=REDACTED',
    );
  });

  it('should leave non-sensitive parameters with similar prefixes unchanged', () => {
    const url = 'https://x.example/a?tokenizer=ok&author=jane';
    expect(defaultSanitizeUrl(url)).toBe(url);
  });
});

describe('sanitizeScriptUrls', () => {
  it.each([
    ['IMG[src="/avatar?token=secret"].onload', 'IMG.onload'],
    ["IMG[src='/avatar?token=secret'].onload", 'IMG.onload'],
    ['IMG[src="/avatar?a[0]=1&token=secret"].onload', 'IMG.onload'],
    [
      'IFRAME[SRC="https://example.test/embed?token=secret"].onload',
      'IFRAME.onload',
    ],
  ])(
    'strips src attributes from event-listener invoker %s',
    (invoker, expected) => {
      expect(
        sanitizeScriptUrls(
          {
            invoker,
            invokerType: 'event-listener',
            sourceURL: 'https://example.test/app.js?token=secret',
          },
          defaultSanitizeUrl,
        ),
      ).toEqual({
        invoker: expected,
        sourceURL: 'https://example.test/app.js?token=REDACTED',
      });
    },
  );

  it('leaves non-src selector attributes and disabled sanitization unchanged', () => {
    expect(
      sanitizeScriptUrls(
        {
          invoker: 'DIV[data-src="/avatar?token=secret"].onclick',
          invokerType: 'event-listener',
          sourceURL: '',
        },
        defaultSanitizeUrl,
      ),
    ).toEqual({
      invoker: 'DIV[data-src="/avatar?token=secret"].onclick',
      sourceURL: '',
    });

    expect(
      sanitizeScriptUrls({
        invoker: 'IMG[src="/avatar?token=secret"].onload',
        invokerType: 'event-listener',
        sourceURL: 'https://example.test/app.js?token=secret',
      }),
    ).toEqual({
      invoker: 'IMG[src="/avatar?token=secret"].onload',
      sourceURL: 'https://example.test/app.js?token=secret',
    });
  });
});

describe('parseUrl', () => {
  const urlFields: Array<keyof URL> = [
    'hash',
    'host',
    'hostname',
    'href',
    'origin',
    'password',
    'pathname',
    'port',
    'protocol',
    'search',
    'username',
  ];
  it('should parse url', () => {
    const url = parseUrl('https://opentelemetry.io/foo');
    urlFields.forEach((field) => {
      expect(typeof url[field]).toBe('string');
    });
  });

  it('should parse relative url', () => {
    const url = parseUrl('/foo');
    urlFields.forEach((field) => {
      expect(typeof url[field]).toBe('string');
    });
  });
});

describe('matchesUrl', () => {
  const urlToTest = 'http://myaddress.com/somepath';

  describe('when urls to match are undefined', () => {
    it('should return false', () => {
      expect(matchesUrl(urlToTest)).toBe(false);
    });
  });

  describe('when urls to match are empty', () => {
    it('should return false', () => {
      expect(matchesUrl(urlToTest, [])).toBe(false);
    });
  });

  describe('when urls to match is the same as url', () => {
    it('should return true', () => {
      expect(matchesUrl(urlToTest, ['http://myaddress.com/somepath'])).toBe(
        true,
      );
    });
  });

  describe('when url is part of urls to match', () => {
    it('should return false', () => {
      expect(matchesUrl(urlToTest, ['http://myaddress.com/some'])).toBe(false);
    });
  });

  describe('when urls to match is part of url - REGEXP', () => {
    it('should return true', () => {
      expect(matchesUrl(urlToTest, [/.+?myaddress\.com/])).toBe(true);
    });
  });

  describe('when url is part of urls to match - REGEXP', () => {
    it('should return false', () => {
      expect(
        matchesUrl(urlToTest, [/http:\/\/myaddress\.com\/somepath2/]),
      ).toBe(false);
    });
  });

  describe('when regex has global flag', () => {
    it('should return true', () => {
      const urlsToMatch = [/myaddr/g];
      // Run test multiple times to ensure same result (git.io/JimS1)
      for (let i = 0; i < 3; i++) {
        expect(matchesUrl(urlToTest, urlsToMatch)).toBe(true);
      }
    });
  });
});

describe('serverPortFromUrl', () => {
  it('should return the default port based on the protocol', () => {
    const secureUrl = parseUrl('https://opentelemetry.io/foo');
    const insecureUrl = parseUrl('http://opentelemetry.io/foo');

    expect(serverPortFromUrl(secureUrl)).toBe(443);
    expect(serverPortFromUrl(insecureUrl)).toBe(80);
  });

  it('should return the port defined in the URL', () => {
    const url = parseUrl('https://opentelemetry.io:8443/foo');

    expect(serverPortFromUrl(url)).toBe(8443);
  });

  it('should return undefined if the port is not a number', () => {
    const url = { port: 'foo' } as URL;

    expect(serverPortFromUrl(url)).toBeUndefined();
  });

  it('should return undefined if the port is not defined and protocol is not known', () => {
    const url = { port: '', protocol: 'bar' } as URL;

    expect(serverPortFromUrl(url)).toBeUndefined();
  });
});
