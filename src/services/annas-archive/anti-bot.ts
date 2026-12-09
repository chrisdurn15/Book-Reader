/**
 * AntiBot — request hardening for Anna's Archive behind Cloudflare.
 *
 * The single most important fix over the previous version: cookies are now
 * CAPTURED from the hidden WebView's real response (per-domain) instead of being
 * fabricated. Cloudflare binds cf_clearance / _cfuvid to a specific mirror domain
 * and only for ~30 minutes, so we must solve the challenge on the domain we are
 * actually talking to, then reuse those cookies.
 */

import type { CookieJar } from './cookie-jar';
import { getRandomUserAgent } from '@/constants/network';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** True for Cloudflare challenge / verification pages. */
export function isCloudflareChallenge(responseText: string): boolean {
  const indicators = [
    'cdn-cgi/challenge-platform',
    'cf-browser-verification',
    'checking your browser',
    'verify you are human',
    'cf-connect',
    'browser check',
  ];
  const lower = responseText.toLowerCase();
  return indicators.some((ind) => lower.includes(ind));
}

/** Random delay in milliseconds to mimic human behaviour. */
export function getRandomDelay(minMs = 1000, maxMs = 5000): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

/** Exponential backoff with jitter. attempt is 1-based. */
export function getBackoffDelay(attempt: number, baseMs = 1500, maxMs = 30000): number {
  const delay = Math.min(baseMs * Math.pow(2, attempt - 1), maxMs);
  return delay + Math.floor(Math.random() * 500);
}

/** Standard browser request headers (no cookies). */
export function createRequestConfig(): Record<string, string> {
  return {
    'User-Agent': getRandomUserAgent(),
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    Connection: 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    'Cache-Control': 'no-cache',
  };
}

/** Build headers for a specific domain, injecting any stored Cloudflare cookies. */
export function buildHeaders(domain: string, jar: CookieJar): Record<string, string> {
  const headers = { ...createRequestConfig(), Cookie: jar.toHeader(domain) ?? '' };
  return headers;
}
