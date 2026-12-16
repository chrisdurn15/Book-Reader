// The local proxy that lets the *web* build stream at all.
//
// Only the browser needs this, and only because of two browser rules that cannot be worked around in the page:
// `vidlink.pro` and `vixsrc.to` send no `Access-Control-Allow-Origin`, and their CDNs want a `Referer`, which is a
// forbidden header. A phone has neither rule, so none of this is in the phone's path — `webProxyBase` is empty
// everywhere except web, and empty means every function here returns null and the app behaves exactly as it did.
//
//   node --experimental-strip-types tools/web-proxy/server.ts
//   npx expo start --web
//
// **No environment variable is required.** It used to be, and that was a design mistake: `EXPO_PUBLIC_*` is inlined by
// Expo at build time, so "did this build get the variable?" became a silent difference between two builds that looked
// identical — and the failure was reported as a CORS problem. On the web the proxy is now simply assumed at
// `http://localhost:8090`, which costs one refused connection when it is not running and nothing else, because
// `resolveViaProxy` returns null and the caller falls through to the ordinary path.
//
// Two overrides remain, for the cases where 8090 is taken: `EXPO_PUBLIC_STREAM_PROXY` at build time, or `?proxy=` in
// the page's URL at run time.

import { Platform } from 'react-native';

const DEFAULT_WEB_PROXY = 'http://localhost:8090';

function tidy(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
}

/** `process.env` may not exist at all in a browser bundle; a missing reference must not break the screen. */
function fromBuildEnv(): string {
  try {
    return tidy(process.env.EXPO_PUBLIC_STREAM_PROXY);
  } catch {
    return '';
  }
}

/** `?proxy=http://192.168.1.10:8090` — lets the address be changed without another build. */
function fromPageUrl(): string {
  try {
    const search = (globalThis as { location?: { search?: string } }).location?.search;
    if (!search) return '';
    return tidy(new URLSearchParams(search).get('proxy'));
  } catch {
    return '';
  }
}

function resolveBase(): string {
  // A phone has no proxy and no business looking for one.
  if (Platform.OS !== 'web') return '';
  return fromBuildEnv() || fromPageUrl() || DEFAULT_WEB_PROXY;
}

/** Empty on a phone; on web, the proxy to try (default `http://localhost:8090`). */
export const webProxyBase = resolveBase();

export const usingStreamProxy = !!webProxyBase;

/**
 * What the last proxy attempt actually did.
 *
 * This exists because "no provider answered" covers four failures with four different fixes, and the message a person
 * reads has to name the right one. Reporting them all as "the browser is not allowed" sends somebody hunting a CORS
 * problem when the real answer is "the proxy is not running".
 */
export type ProxyOutcome = 'not-configured' | 'untried' | 'ok' | 'unreachable' | 'refused';

let lastOutcome: ProxyOutcome = webProxyBase ? 'untried' : 'not-configured';

export function proxyOutcome(): ProxyOutcome {
  return lastOutcome;
}

export type ProxyStream = {
  url: string;
  /** `hls` needs `contentType: 'hls'`; a proxied URL has no extension to guess from. */
  kind: 'hls' | 'file';
  provider?: string;
  durationSeconds?: number;
};

/**
 * Ask the proxy to resolve an episode page.
 *
 * `avoid` names providers that just failed, so a retry asks for a *different* one. Measured: `vidlink.pro` resolves an
 * episode and then its CDN answers 429; without this the app's one retry got the same provider and the same 429 — two
 * identical failures with no fallback, even though a second provider was available the whole time.
 *
 * Returns null for every kind of "no": not configured, proxy not running, provider refused, malformed answer. The
 * caller then tries the providers directly, which is what a web build without a proxy does anyway — so a dead proxy
 * degrades to today's behaviour rather than to a stuck spinner.
 */
export async function resolveViaProxy(pageUrl: string, avoid: string[] = []): Promise<ProxyStream | null> {
  if (!webProxyBase) return null;
  const avoidQuery = avoid.length ? '&avoid=' + encodeURIComponent(avoid.join(',')) : '';
  let response: Response;
  try {
    response = await fetch(webProxyBase + '/resolve?page=' + encodeURIComponent(pageUrl) + avoidQuery);
  } catch {
    // Nothing listening — or the page was loaded before the proxy was started.
    lastOutcome = 'unreachable';
    return null;
  }
  if (!response.ok) {
    lastOutcome = 'refused';
    return null;
  }
  try {
    const body = (await response.json()) as {
      url?: string;
      kind?: string;
      provider?: string;
      durationSeconds?: number;
    };
    if (!body || typeof body.url !== 'string' || !body.url) {
      lastOutcome = 'refused';
      return null;
    }
    lastOutcome = 'ok';
    return {
      url: body.url,
      kind: body.kind === 'hls' ? 'hls' : 'file',
      provider: body.provider,
      durationSeconds: body.durationSeconds,
    };
  } catch {
    lastOutcome = 'refused';
    return null;
  }
}
