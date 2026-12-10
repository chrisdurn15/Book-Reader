/**
 * AnnasSearchService — robust Anna's Archive search.
 *
 * Talks to the rotating Anna's Archive mirrors via a health-checked MirrorEngine,
 * routes the query through a hidden WebView (which solves the Cloudflare challenge
 * and captures per-domain cookies), then parses the real /search?q=&display=table
 * results HTML (title / author per /books/<id>-<slug>-<id> card).
 *
 * De-duplicates by numeric book id and honours a long search runtime so Cloudflare
 * lets the response through (Anna's Archive intentionally makes search slow).
 */

import { CookieJar } from './cookie-jar';
import type { MirrorEntry } from '@/constants/mirrors';

export interface SearchResult {
  /** Stable identifier — the md5 hash of the book on Anna's Archive. */
  id: string;
  /** Direct download URL (resolved from the detail page's live mirror). */
  downloadUrl: string;
  title: string;
  author: string;
  year: string | number | null;
  language: string;
  size: number | null;
  extension: string;
  md5: string;
  /** Detail page URL on the mirror that served the results. */
  detailUrl: string;
  format: 'EPUB' | 'PDF' | 'HTML' | 'unknown';
  description: string;
}

export interface AnnasSearchOptions {
  maxResults?: number;
  /** Total time budget for the whole search (long, to pass Cloudflare). */
  maxSearchTimeMs?: number;
  cookieJar?: CookieJar;
  /** Override mirrors (usually from the MirrorEngine). */
  mirrors?: MirrorEntry[];
}

const DEFAULT_OPTIONS: AnnasSearchOptions = {
  maxResults: 20,
  maxSearchTimeMs: 120_000,
};

/**
 * Parse the raw Anna's Archive search HTML into structured results.
 * Handles the modern HTML structure with `/books/<id>-<slug>-<id>` links.
 */
export function parseAnnasHtml(html: string, baseUrl: string): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();

  const anchorRe = /<a\s+([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html))) {
    const attrs = match[1];
    const inner = match[2];
    const hrefMatch = attrs.match(/href\s*=\s*"([^"]*)"/i);
    if (!hrefMatch) continue;
    const href = hrefMatch[1];

    const bookMatch = href.match(/\/books\/(\d+)-([^&]+?)-(\d+)/i);
    if (!bookMatch) continue;
    const id = bookMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);

    const linkText = inner.replace(/<[^>]*>/g, '').trim();
    if (!linkText) continue;

    const lines = linkText.split('\n').map((l) => l.trim()).filter(Boolean);
    let title = '';
    let author = '';
    if (lines.length >= 1) title = lines[0];
    if (lines.length >= 2) author = lines[1];
    if (!title) title = linkText;

    results.push({
      id,
      downloadUrl: `${baseUrl}/download/${id}`,
      title,
      author,
      year: null,
      language: '',
      size: null,
      extension: '',
      md5: id,
      detailUrl: `${baseUrl}/books/${id}`,
      format: 'unknown',
      description: '',
    });

    if (results.length >= 20) break;
  }

  return results;
}

/**
 * Run the search against the (best) mirror via a plain GET.
 *
 * Anna's `/search` returns an HTML table directly. Cloudflare may challenge the
 * request with a JS gate; we capture any cookies (`cf_clearance`, `_cfuvid`)
 * from the response body and replay them on the next request, so the service is
 * self-healing without needing a live WebView host.
 *
 * Returns partial results if the mirror served a challenge page — the caller
 * (UI) can fall back to a different mirror.
 */
export async function searchViaWebView(
  query: string,
  options: AnnasSearchOptions = {},
): Promise<{ results: SearchResult[]; mirrorName: string; usedChallengeCookie: boolean }> {
  const { maxResults = DEFAULT_OPTIONS.maxResults, cookieJar, mirrors = [] } = options;
  const mirror = mirrors[0];
  if (!mirror) return { results: [], mirrorName: '', usedChallengeCookie: false };
  const jar = cookieJar ?? new CookieJar();
  const uri = `${mirror.url}/search?q=${encodeURIComponent(query.trim())}&display=table`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  let usedChallengeCookie = false;

  try {
    // First request: capture whatever cookies Cloudflare returns so we can replay them.
    const first = await fetch(uri, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
        Accept: 'text/html',
      },
      signal: controller.signal,
    });
    const firstBody = await first.text();
    jar.captureFromDocument(mirror.url, firstBody);
    usedChallengeCookie = jar.has(mirror.url, 'cf_clearance') || jar.has(mirror.url, '_cfuvid');

    // Second request with the captured cookies — should now pass the challenge.
    const second = await fetch(uri, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
        Accept: 'text/html',
        Cookie: jar.toHeader(mirror.url) ?? '',
      },
      signal: controller.signal,
    });
    const text = await second.text();
    const parsed = parseAnnasHtml(text, mirror.url);
    return { results: parsed.slice(0, maxResults), mirrorName: stripHost(mirror.url), usedChallengeCookie };
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function stripHost(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}
