import { BookResult, SearchOptions } from '../types';
import { getRandomUserAgent } from '../../../constants/network';

const MIRRORS = [
  'https://annas-archive.org',
  'https://annas-archive.gl',
  'https://annas-archive.li',
];

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    return await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': headers?.['User-Agent'] ?? getRandomUserAgent(),
        'Accept': 'text/html',
        ...headers
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, '').trim();
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

const SIZE_RE = /^\d+(?:\.\d+)?\s*[KMGT]B$/i;
const YEAR_RE = /^(?:1[0-9]\d{2}|20\d{2})$/;
const EXT_RE = /^[A-Z][A-Z0-9]{1,6}$/;
const LANG_RE = /\[([a-z]{2,3})\]/;

function parseMetadataStrip(strip: string): {
  language?: string;
  extension?: string;
  size?: string;
  year?: string;
} {
  const out: ReturnType<typeof parseMetadataStrip> = {};
  for (const raw of strip.split('·')) {
    const seg = raw.replace(/🚀/g, '').trim();
    if (!seg) continue;
    if (!out.year && YEAR_RE.test(seg)) {
      out.year = seg;
    } else if (!out.size && SIZE_RE.test(seg)) {
      out.size = seg.replace(/\s/g, '');
    } else if (!out.language) {
      const m = seg.match(LANG_RE);
      if (m) out.language = m[1];
    }
    if (!out.extension && EXT_RE.test(seg)) {
      out.extension = seg.toLowerCase();
    }
  }
  return out;
}

function parseAnnasHtml(html: string, baseUrl: string): BookResult[] {
  const results: BookResult[] = [];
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

    const linkText = decodeHtml(stripTags(inner));
    if (!linkText || /^save$/i.test(linkText)) continue;

    const start = Math.max(0, match.index - 1200);
    const end = Math.min(html.length, match.index + 1200);
    const context = html.slice(start, end);
    const plain = decodeHtml(stripTags(context));

    const title = linkText.slice(0, 200);

    let author = '';
    const lines = plain
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    const titleIdx = lines.findIndex((l) => l.includes(title.slice(0, 30)));
    if (titleIdx !== -1) {
      for (
        let i = titleIdx + 1;
        i < Math.min(lines.length, titleIdx + 6);
        i++
      ) {
        const l = lines[i];
        if (
          l.length >= 2 &&
          l.length < 100 &&
          !/^\d+[.,]?\d*$/.test(l) &&
          !SIZE_RE.test(l) &&
          !YEAR_RE.test(l) &&
          !EXT_RE.test(l) &&
          !/^(english|save|download|book|fiction|nonfiction)/i.test(l)
        ) {
          author = l;
          break;
        }
      }
    }

    let meta = parseMetadataStrip('');
    for (const l of lines) {
      if (
        l.includes('·') &&
        (SIZE_RE.test(l) || YEAR_RE.test(l) || LANG_RE.test(l))
      ) {
        meta = parseMetadataStrip(l);
        break;
      }
    }

    seen.add(md5);

    results.push({
      id: `annas:${md5}`,
      title,
      author,
      year: meta.year,
      language: meta.language,
      extension: meta.extension,
      size: meta.size,
      detailUrl: `${baseUrl}/md5/${md5}`,
      source: 'annas',
    });
  }

  return results;
}

export async function searchAnnasArchive(
  query: string,
  options: SearchOptions = {},
): Promise<BookResult[]> {
  const { limit = 20, timeoutMs = 15000, signal } = options;
  const trimmed = query.trim();
  if (!trimmed) return [];
  const encoded = encodeURIComponent(trimmed);

  let lastError: unknown = null;
  let retryCount = 0;

  for (const base of MIRRORS) {
    try {
      const url = `${base}/search?q=${encoded}&display=table`;
      const response = await fetchWithTimeout(
        url,
        timeoutMs * (1 + retryCount),
        signal,
        { 'User-Agent': getRandomUserAgent() }
      );
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status}`);
        retryCount++;
        continue;
      }
      const html = await response.text();
      if (html.length < 2000) {
        lastError = new Error(`short response (${html.length} bytes)`);
        retryCount++;
        continue;
      }
      const parsed = parseAnnasHtml(html, base).slice(0, limit);
      console.log(
        `[Anna] ${base} html=${html.length}B parsed=${parsed.length}`,
      );
      if (parsed.length > 0) return parsed;
    } catch (err) {
      lastError = err;
      retryCount++;
    }
  }

  if (lastError) {
    console.warn('[Anna] search failed:', (lastError as Error).message);
  }
  return [];
}
