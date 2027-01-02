/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const SENSITIVE_PARAMS = [
  'password',
  'passwd',
  'secret',
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'jwt',
  'session',
  'sessionid',
  'key',
  'private_key',
  'client_secret',
  'client_id',
  'signature',
  'hash',
  'AWSAccessKeyId',
  'Signature',
  'sig',
  'X-Amz-Signature',
  'X-Amz-Credential',
  'X-Amz-Security-Token',
  'X-Goog-Signature',
];
const QUERY_SHAPED_FRAGMENT = /^(?:[^=&/]*&)*[^=&/]+=/;

function redactParams(params: URLSearchParams): boolean {
  let changed = false;
  for (const param of SENSITIVE_PARAMS) {
    if (params.has(param)) {
      params.set(param, 'REDACTED');

      changed = true;
    }
  }
  return changed;
}

/**
 * Default URL sanitization function that redacts credentials and sensitive query parameters.
 * This is the default implementation used when no custom sanitizeUrl callback is provided.
 *
 * @param url - The URL to sanitize
 * @returns The sanitized URL with credentials and sensitive parameters redacted
 */
export function defaultSanitizeUrl(url: string): string {
  try {
    const urlObj = new URL(url);
    if (urlObj.username || urlObj.password) {
      urlObj.username = 'REDACTED';
      urlObj.password = 'REDACTED';
    }
    redactParams(urlObj.searchParams);
    const fragment = urlObj.hash.slice(1);
    if (QUERY_SHAPED_FRAGMENT.test(fragment)) {
      const fragmentParams = new URLSearchParams(fragment);
      if (redactParams(fragmentParams)) {
        urlObj.hash = fragmentParams.toString();
      }
    }
    return urlObj.toString();
  } catch {
    let sanitized = url.replace(/\/\/[^:/@]+:[^/@]+@/, '//REDACTED:REDACTED@');
    for (const param of SENSITIVE_PARAMS) {
      const regex = new RegExp(`([?&#]${param}(?:%3D|=))[^&#]*`, 'gi');
      sanitized = sanitized.replace(regex, '$1REDACTED');
    }

    return sanitized;
  }
}

// Only classic-script and module-script invokers report a script URL.
// Other types report names like BUTTON#checkout.onclick or IMG[src="..."].onload.
export function sanitizeScriptUrls(
  script: {
    invoker: string;
    invokerType: string;
    sourceURL: string;
  },
  sanitizeUrl?: (url: string) => string,
): { invoker: string; sourceURL: string } {
  const { invoker, invokerType, sourceURL } = script;
  if (!sanitizeUrl) {
    return { invoker, sourceURL };
  }
  return {
    invoker:
      typeof invoker === 'string'
        ? invokerType === 'classic-script' || invokerType === 'module-script'
          ? sanitizeUrl(invoker)
          : invoker.replace(/\[src=("[^"]*"|'[^']*'|[^\]]*)\]/gi, '')
        : invoker,
    // The browser reports an empty string when it cannot resolve the source URL.
    sourceURL:
      typeof sourceURL === 'string' && sourceURL
        ? sanitizeUrl(sourceURL)
        : sourceURL,
  };
}

/**
 * Parses a URL, resolving relative URLs against document.baseURI (or location.href)
 * @param url
 */
export function parseUrl(url: string): URL {
  return new URL(url, document?.baseURI || location?.href);
}

/**
 * Tells if the given URL matches any of the string|RegExp provided in the list
 * @param url
 * @param urlsToMatch
 */
export function matchesUrl(
  url: string,
  urlsToMatch?: Array<string | RegExp>,
): boolean {
  if (!urlsToMatch) {
    return false;
  }

  for (const urlToMatch of urlsToMatch) {
    if (typeof urlToMatch === 'string') {
      if (url === urlToMatch) {
        return true;
      }
    } else if (url.match(urlToMatch)) {
      return true;
    }
  }
  return false;
}

const HTTP_PORT_FROM_PROTOCOL: { [key: string]: string } = {
  'https:': '443',
  'http:': '80',
};
/**
 * Extracts the server port from the given URL object
 */
export function serverPortFromUrl(url: URL): number | undefined {
  const serverPort = Number(url.port || HTTP_PORT_FROM_PROTOCOL[url.protocol]);
  // Guard with `if (serverPort)` because `Number('') === 0`.
  if (serverPort && !Number.isNaN(serverPort)) {
    return serverPort;
  } else {
    return undefined;
  }
}
