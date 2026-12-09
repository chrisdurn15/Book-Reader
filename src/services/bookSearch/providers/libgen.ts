import { BookResult, SearchOptions } from '../types';
import { getRandomUserAgent } from '../../../constants/network';
import { LIBGEN_MIRRORS } from '../../../constants/mirrors';

const MIRRORS = LIBGEN_MIRRORS.map((m) => m.url);


const FAILURE_COOLDOWN_MS = 60_000;
const mirrorHealth = new Map<string, number>();

function isHealthy(m: string): boolean {
  return Date.now() >= (mirrorHealth.get(m) ?? 0);
}
function markDown(m: string): void {
  mirrorHealth.set(m, Date.now() + FAILURE_COOLDOWN_MS);
}
function markUp(m: string): void {
  mirrorHealth.delete(m);
}

async function fetchWithTimeout(
  url: string,
  opts: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort);
  try {
    return await fetch(url, {
      ...opts,
      headers: {
        'User-Agent': headers?.['User-Agent'] ?? getRandomUserAgent(),
        ...opts.headers,
        ...headers,
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(s: string): string {
  return decodeHtml(s.replace(/<[^>]*>/g, '')).trim();
}

function resolveUrl(href: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith('//')) return `https:${href}`;
  if (href.startsWith('/')) return `${baseUrl}${href}`;
  return `${baseUrl}/${href}`;
}

const MIRROR_LABEL_RE =
  /^(libgen(\.[a-z]+)?|library\.lol|libgen\.gs|libgen\.pm|libgen\.is|libgen\.rs|libgen\.li|libgen\.lc|libgen\.vg|libgen\.la|libgen\.bz|libgen\.gl|libgen\.st|cdn|torrent|torrents|magzdb|nexus|1lib|z-lib|zlibrary)$/i;
const DOWNLOAD_HREF_RE = /\/(get\.php|ads\.php|torrents?\.php|\/main\/)/i;

function parseLibGenHtml(html: string, baseUrl: string): BookResult[] {
  const anchorRe = /<a\s+([^>]*)>([\s\S]*?)<\/a>/gi;
  const md5Re = /[?&]md5=([a-f0-9]{32})/i;

  const byMd5 = new Map<string, { title: string; href: string }>();
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(html))) {
    const attrs = m[1];
    const inner = m[2];
    const hrefMatch = attrs.match(/href\s*=\s*"([^"]*)"/i);
    if (!hrefMatch) continue;
    const href = hrefMatch[1];
    const md5Match = href.match(md5Re);
    if (!md5Match) continue;
    if (DOWNLOAD_HREF_RE.test(href)) continue;

    const text = stripTags(inner);
    if (!text || text.length < 2) continue;
    if (MIRROR_LABEL_RE.test(text)) continue;

    const md5 = md5Match[1].toLowerCase();
    const existing = byMd5.get(md5);
    if (!existing || text.length > existing.title.length) {
      byMd5.set(md5, { title: text, href });
    }
  }

  const results: BookResult[] = [];
  for (const [md5, { title, href }] of byMd5) {
    let author = '';
    let year: string | undefined;
    let language: string | undefined;
    let size: string | undefined;
    let extension: string | undefined;

    let searchFrom = 0;
    let rowHtml = '';
    while (true) {
      const trStart = html.indexOf('<tr', searchFrom);
      if (trStart === -1) break;
      const trEnd = html.indexOf('</tr>', trStart);
      if (trEnd === -1) break;
      const candidate = html.slice(trStart, trEnd + 5);
      if (candidate.toLowerCase().includes(`md5=${md5}`)) {
        rowHtml = candidate;
        break;
      }
      searchFrom = trEnd + 5;
    }

    if (rowHtml) {
      const cells: string[] = [];
      const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(rowHtml))) cells.push(cm[1]);

      for (const c of cells) {
        if (c.toLowerCase().includes(`md5=${md5}`)) {
          const br = c.match(/<br[^>]*\/?>([\s\S]*?)(?:<br|<\/td>|$)/i);
          if (br) author = stripTags(br[1]).replace(/^by\s+/i, '').trim();
          break;
        }
      }

      for (const c of cells) {
        const t = stripTags(c);
        if (!year && /^(19|20)\d{2}$/.test(t)) year = t;
        if (
          !extension &&
          /^(pdf|epub|mobi|azw3|djvu|fb2|txt|cbr|cbz|rtf|doc|docx)$/i.test(t)
        ) {
          extension = t.toLowerCase();
        }
        if (!size && /^\d+(\.\d+)?\s*(B|KB|MB|GB)$/i.test(t)) size = t;
        if (
          !language &&
          /^(english|german|french|spanish|italian|russian|chinese|japanese|portuguese|dutch|polish|arabic|turkish)$/i.test(
            t,
          )
        ) {
          language = t;
        }
      }
    }

    const detailUrl =
      resolveUrl(href, baseUrl) || `${baseUrl}/book/index.php?md5=${md5}`;

    results.push({
      id: `libgen:${md5}`,
      title,
      author,
      year,
      language,
      size,
      extension,
      detailUrl,
      source: 'libgen',
    });
  }

  return results;
}

async function fetchOneMirror(
  mirror: string,
  encodedQuery: string,
  timeoutMs: number,
  retryCount: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<BookResult[]> {
  const url = `${mirror}/index.php?req=${encodedQuery}&open=0&res=25&view=simple&phrase=1&column=def`;
  const response = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: { Accept: 'text/html' },
    },
    timeoutMs * (1 + retryCount),
    signal,
    { ...headers, 'User-Agent': headers?.['User-Agent'] ?? getRandomUserAgent() }
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  if (html.length < 2000 || html.includes('502 Bad Gateway')) {
    throw new Error(`Blocked? response only ${html.length} bytes`);
  }
  return parseLibGenHtml(html, mirror);
}

export async function searchLibGen(
  query: string,
  options: SearchOptions = {},
): Promise<BookResult[]> {
  const { limit = 20, timeoutMs = 10000, signal } = options;
  const trimmed = query.trim();
  if (!trimmed) return [];
  const encoded = encodeURIComponent(trimmed);

  let candidates = MIRRORS.filter(isHealthy);
  if (candidates.length === 0) candidates = [...MIRRORS];

  const outcomes = await Promise.all(
    candidates.map(async (mirror) => {
      try {
        const results = await fetchOneMirror(mirror, encoded, timeoutMs, 0, signal);
        markUp(mirror);
        return { mirror, results };
      } catch (err) {
        console.warn(`[LibGen] ${mirror} failed:`, (err as Error).message);
        markDown(mirror);
        return { mirror, results: [] as BookResult[] };
      }
    }),
  );

  const merged: BookResult[] = [];
  const seen = new Set<string>();
  for (const { results } of outcomes) {
    for (const book of results) {
      if (seen.has(book.id)) continue;
      seen.add(book.id);
      merged.push(book);
      if (merged.length >= limit) return merged;
    }
  }
  return merged;
}
