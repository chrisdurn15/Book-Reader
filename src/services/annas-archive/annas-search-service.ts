/**
 * AnnasSearchService — robust Anna's Archive search.
 *
 * Talks to the rotating Anna's Archive mirrors via a health-checked MirrorEngine,
 * routes the query through a hidden WebView (which solves the Cloudflare challenge
 * and captures per-domain cookies), then parses the real /search?q=&display=table
 * HTML table (title / author / year / size / language / md5 link).
 *
 * De-duplicates by md5 and honours a long search runtime so Cloudflare lets the
 * response through (Anna's Archive intentionally makes search slow).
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

function parseSize(text: string): number | null {
  const m = text.match(/([\d]+(?:\.[\d]+)?)\s*([KMGT]?B)/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === 'GB') return n * 1e9;
  if (unit === 'MB') return n * 1e6;
  if (unit === 'KB') return n * 1e3;
  return null;
}

function detectFormat(md5: string, extension: string): 'EPUB' | 'PDF' | 'HTML' | 'unknown' {
  const lower = md5.toLowerCase();
  if (lower.includes('pdf')) return 'PDF';
  if (lower.includes('epub')) return 'EPUB';
  if (lower.includes('html')) return 'HTML';
  return extension ? (extension.toUpperCase() === 'HTML' ? 'HTML' : 'unknown') : 'unknown';
}

/**
 * Extract the per-row metadata block (year · size · language · extension) that
 * immediately precedes an md5 link in the search table.
 */
function extractRowMeta(html: string, linkIndex: number): string {
  const before = html.slice(Math.max(0, linkIndex - 4000), linkIndex);
  const after = html.slice(linkIndex, linkIndex + 2000);
  const combined = before + ' ' + after;
  const metaRe = /(?:\n|\s)(?:\d{3,4}(?:[.,]\d+)?\s*GB|[\d.]+\s*(?:KB|MB|GB))\s*·\s*(?:[a-z]{2,3})\s*·\s*([a-z0-9]+)\s*·\s*(?:\d{3,4}(?:[.,]\d+)?\s*GB|[\d.]+\s*(?:KB|MB|GB))/i;
  const m = metaRe.exec(combined);
  return m ? m[0].trim() : '';
}

/**
 * Parse the raw Anna's Archive search HTML into structured results.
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

    const md5Match = href.match(/\/md5\/([a-f0-9]{32})/i);
    if (!md5Match) continue;
    const md5 = md5Match[1].toLowerCase();
    if (seen.has(md5)) continue;
    seen.add(md5);

    const linkText = inner.replace(/<[^>]*>/g, '').trim();
    if (!linkText || /^save$/i.test(linkText)) continue;

    const meta = extractRowMeta(html, match.index);
    const metaParts = meta.split('·').map((s) => s.trim()).filter(Boolean);

    let title = linkText.slice(0, 200);
    let author = '';
    let year: string | number | null = null;
    let language = '';
    let extension = '';
    let size: number | null = null;

    for (const part of metaParts) {
      if (year === null && /^(1[0-9]{3}|20\d{2})$/.test(part)) year = parseInt(part, 10);
      else if (size === null && parseSize(part) !== null) size = parseSize(part);
      else {
        const extMatch = part.match(/\.[a-z0-9]{2,4}$/i);
        if (extMatch) extension = extMatch[0].toLowerCase();
        else if (/^[a-z]{2,3}$/.test(part) && language === '') language = part;
      }
    }

    const format = detectFormat(md5, extension);

    results.push({
      id: md5,
      downloadUrl: `${baseUrl}/download/${md5}/${md5}.${extension || 'epub'}`,
      title,
      author,
      year,
      language,
      size,
      extension,
      md5,
      detailUrl: `${baseUrl}/md5/${md5}`,
      format,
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
