/**
 * LibGen: one implementation of search, parsing and download resolution.
 *
 * This is the only LibGen implementation in the app (an older copy inside the screen and a second
 * one in a removed search stack are both gone), and it fixes two real bugs:
 *
 * 1. The mirror list it searched did not include any host that still answered, so every search
 *    returned nothing. Order now comes from `libgenMirrorList()`, which puts measured-healthy
 *    mirrors first.
 * 2. `GET <mirror>/get.php?md5=<md5>` is an HTML *landing page*, not a file — handing that URL to
 *    `FileSystem.createDownloadResumable` saved a web page. The real chain, verified 2026-12-13:
 *
 *      /get.php?md5=<md5>                       → 200 HTML, contains
 *        <a href="get.php?md5=<md5>&key=<KEY>">  ← relative: must be resolved against the page
 *      /get.php?md5=<md5>&key=<KEY>             → 206, redirects to
 *      https://cdnN.booksdl.lc/get.php?md5=…    → the file
 *
 * The `key=` anchor is matched by pattern on purpose: those landing pages also link to ads and
 * sponsors, and "the first link on the page" is often one of them.
 */
import { LIBGEN_MIRRORS } from '../constants/mirrors';

// LibGen answers some user agents with a ~640 B stub instead of the page, which is why the search used
// to report "short page, no rows" at random. One realistic desktop Chrome agent is used for every
// request to this site, and it is the one measured working.
const LIBGEN_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export type LibgenRow = {
  md5: string;
  title: string;
  author: string;
  year: string;
  language: string;
  pages: string;
  sizeBytes: number | null;
  ext: string;
  /** The mirror whose table this row came from, so the download can start there. */
  mirror: string;
};

const DOWN_MS = 10 * 60 * 1000;
const GONE_MS = 24 * 60 * 60 * 1000;

const downUntil = new Map<string, number>();

function isUp(mirror: string): boolean {
  return Date.now() >= (downUntil.get(mirror) ?? 0);
}

export function markLibgenMirrorDown(mirror: string, ttlMs = DOWN_MS): void {
  downUntil.set(mirror, Date.now() + ttlMs);
}

function markUp(mirror: string): void {
  downUntil.delete(mirror);
}

/** Seed order from `constants/mirrors`, then healthy first, then the rest as a last resort. */
export function libgenMirrorList(): string[] {
  const seed = [...LIBGEN_MIRRORS].sort((a, b) => a.priority - b.priority).map((m) => m.url);
  const healthy = seed.filter(isUp);
  const down = seed.filter((m) => !isUp(m));
  return [...healthy, ...down];
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(s: string): string {
  return decodeHtml(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function parseSizeBytes(text: string): number | null {
  const m = text.match(/(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === 'GB') return Math.round(n * 1e9);
  if (unit === 'MB') return Math.round(n * 1e6);
  if (unit === 'KB') return Math.round(n * 1e3);
  return Math.round(n);
}

const EXT_RE = /^(pdf|epub|mobi|azw3|azw|fb2|djvu|txt|cbr|cbz|rtf|doc|docx|chm|lit)$/i;

/**
 * Parse the table LibGen returns for `display=table`.
 *
 * Columns are stable on the live mirrors (9 <td> per row): [0] title (with "Book"/file-id badges),
 * [1] the search word, [2] author, [3] year, [4] language, [5] pages, [6] size (a /file.php link),
 * [7] extension, [8] mirror badges. The md5 appears in the [8] links (?md5=…).
 *
 * The per-cell regex fallback is kept for the `view=simple` list (no <td> at all) and for any row
 * whose column count changes — a table that shifts must degrade, not return nothing.
 */
export function parseLibgenTable(html: string, mirror: string): LibgenRow[] {
  const rows: LibgenRow[] = [];
  const seen = new Set<string>();
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let m: RegExpExecArray | null;

  while ((m = trRe.exec(html)) !== null) {
    const rowHtml = m[1];
    const md5Match = rowHtml.match(/\b([a-f0-9]{32})\b/i);
    if (!md5Match) continue;
    const md5 = md5Match[1].toLowerCase();
    if (seen.has(md5)) continue;

    const cells: string[] = [];
    const cellRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowHtml))) cells.push(cm[1]);

    let title = '';
    let author = '';
    let year = '';
    let language = '';
    let pages = '';
    let sizeBytes: number | null = null;
    let ext = '';

    if (cells.length >= 7) {
      // Title: the anchor that links to the edition/book page. Attribute values on these rows can
      // contain ">" (the tooltip title has a <br> in it), so the attribute part must allow quoted
      // runs — a plain [^>]* stops early and returns half an attribute as the title.
      const titleCell = cells[0];
      const anchors = [...titleCell.matchAll(/<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a>/gi)];
      const editionAnchor = anchors.find((a) => /href\s*=\s*"[^"]*(edition\.php|\/book\/)/i.test(a[1] || ''));
      const titleAnchor =
        editionAnchor ??
        anchors.find((a) => {
          const attrs = a[1] || '';
          const text = stripTags(a[2] || '');
          if (/data-toggle/i.test(attrs)) return false;
          return text.length > 1 && !EXT_RE.test(text) && !/^(b|f|Book|Add\/Edit)/i.test(text);
        });
      title = titleAnchor ? stripTags(titleAnchor[2]) : stripTags(titleCell);
      // Drop the trailing "b" / "f 5329023" badge text if the anchor lookup failed.
      title = title.replace(/\s+[bf]\s+\d+$/i, '').trim();

      author = stripTags(cells[2] ?? '');
      year = (stripTags(cells[3] ?? '').match(/\b(1[5-9]\d{2}|20\d{2})\b/) ?? [''])[0];
      language = stripTags(cells[4] ?? '');
      pages = (stripTags(cells[5] ?? '').match(/\b\d{1,5}\b/) ?? [''])[0];
      sizeBytes = parseSizeBytes(stripTags(cells[6] ?? ''));
      const extText = stripTags(cells[7] ?? '');
      ext = EXT_RE.test(extText) ? extText.toLowerCase() : '';
    } else {
      // `view=simple` list: no cells, so fall back to the row's own text.
      title = stripTags(rowHtml.replace(/<nobr[\s\S]*?<\/nobr>/gi, ' '));
      const extMatch = rowHtml.match(/\b(pdf|epub|mobi|azw3|azw|fb2|djvu|txt|cbr|cbz|rtf|docx?)\b/i);
      ext = extMatch ? extMatch[1].toLowerCase() : '';
      sizeBytes = parseSizeBytes(stripTags(rowHtml));
    }

    if (!title || title.length < 2) continue;
    seen.add(md5);
    rows.push({ md5, title, author, year, language, pages, sizeBytes, ext, mirror });
  }

  return rows;
}

/** HEAD only: follows the redirect to the file's CDN without transferring the file. */
async function fetchHead(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; finalUrl: string; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': LIBGEN_UA, Accept: '*/*' },
      signal: controller.signal,
    });
    return {
      ok: res.ok,
      status: res.status,
      finalUrl: res.url || url,
      contentType: (res.headers.get('content-type') ?? '').toLowerCase(),
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function fetchText(url: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': LIBGEN_UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** The search URL these mirrors actually answer (verified 2026-12-13). */
export function libgenSearchUrl(mirror: string, query: string): string {
  const q = encodeURIComponent(query.trim());
  return (
    `${mirror}/index.php?req=${q}&columns[]=t&columns[]=a&objects[]=f` +
    '&open=0&res=25&view=simple&phrase=1&display=table'
  );
}

export type LibgenSearchOptions = { timeoutMs?: number; signal?: AbortSignal; limit?: number };

/**
 * Search every mirror in health order and merge by md5. A mirror that fails is marked down; a
 * mirror that answers with no rows is not penalised (it is a real "no results" answer).
 */
export async function searchLibgenRows(
  query: string,
  options: LibgenSearchOptions = {},
): Promise<LibgenRow[]> {
  const { timeoutMs = 12000, signal, limit = 40 } = options;
  const trimmed = query.trim();
  if (!trimmed) return [];

  const mirrors = libgenMirrorList();
  const perMirror = await Promise.all(
    mirrors.map(async (mirror) => {
      try {
        const html = await fetchText(libgenSearchUrl(mirror, trimmed), timeoutMs, signal);
        markUp(mirror);
        // A parked domain or a WAF page is short and has no rows; treat it as a failure, not a miss.
        const rows = parseLibgenTable(html, mirror);
        if (rows.length === 0 && html.length < 4000) {
          markLibgenMirrorDown(mirror);
          console.warn(`[libgen] ${mirror}: short page (${html.length}B), no rows`);
        }
        return rows;
      } catch (err) {
        const message = (err as Error).message;
        // A 404 on search means the mirror no longer serves that path: keep it out for a day.
        // Anything else (timeout, refused connection, WAF) is usually short-lived.
        markLibgenMirrorDown(mirror, /HTTP 404|HTTP 410/.test(message) ? GONE_MS : DOWN_MS);
        console.warn(`[libgen] ${mirror} failed: ${message}`);
        return [] as LibgenRow[];
      }
    }),
  );

  const merged: LibgenRow[] = [];
  const seen = new Set<string>();
  for (const rows of perMirror) {
    for (const row of rows) {
      if (seen.has(row.md5)) continue;
      seen.add(row.md5);
      merged.push(row);
      if (merged.length >= limit) return merged;
    }
  }
  return merged;
}

/**
 * Resolve a downloadable file URL for one md5.
 *
 * Reads only the small `/get.php?md5=` landing page and returns the `key=` link from it, made
 * absolute. The downloader streams that URL to disk and follows its redirect to the CDN.
 *
 * **Never fetch the file here.** An earlier version "verified" the keyed URL with a ranged fetch;
 * React Native's fetch buffers the whole body, and these CDNs ignore `Range`, so resolving a book
 * meant pulling tens or hundreds of megabytes into JS memory for nothing — which the phone answered
 * by killing the app. The downloaded file's first bytes are checked after the fact instead.
 *
 * The `key=` token is minted per page view and the CDN in front of it answers `502` often enough to
 * matter, so a failure re-fetches the landing page once for a fresh key before giving up.
 */
export async function resolveLibgenFile(
  mirror: string,
  md5: string,
  timeoutMs = 10000,
): Promise<string> {
  let lastError: Error = new Error(`${mirror}: no attempt made`);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await resolveOnce(mirror, md5, timeoutMs);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === 0) await new Promise((r) => setTimeout(r, 700));
    }
  }

  throw lastError;
}

async function resolveOnce(mirror: string, md5: string, timeoutMs: number): Promise<string> {
  const landing = `${mirror}/get.php?md5=${md5}`;
  const html = await fetchText(landing, timeoutMs);

  const keyHref =
    html.match(/href="([^"]*get\.php\?md5=[a-f0-9]{32}&(?:amp;)?key=[^"]+)"/i)?.[1] ??
    html.match(/href="([^"]*[?&](?:amp;)?key=[^"]+)"/i)?.[1];
  if (!keyHref) throw new Error(`${mirror}: the file page had no key link`);

  const keyed = absoluteUrl(keyHref.replace(/&amp;/g, '&'), landing);

  // A HEAD costs nothing and follows the redirect to `cdnN.booksdl.lc`, which is the URL the
  // downloader wants. A page instead of a file means this key landed on an interstitial, so the
  // caller moves on (and the retry asks for a fresh key).
  const head = await fetchHead(keyed, timeoutMs).catch(() => null);
  if (head) {
    if (!head.ok) throw new Error(`${mirror}: the file link answered ${head.status}`);
    if (head.contentType.includes('text/html')) throw new Error(`${mirror}: the file link returned a page`);
    if (head.finalUrl && head.finalUrl !== keyed) return head.finalUrl;
  }

  // No HEAD answer, or no redirect: the keyed URL itself serves the file, so hand it over anyway.
  return keyed;
}

/**
 * Joins a link from the landing page to an absolute URL.
 *
 * Written by hand because React Native's `URL` polyfill is partial (it trims the base's trailing
 * slash and has never fully resolved relative paths), and the link on this page is relative with no
 * leading slash: `get.php?md5=<md5>&key=<KEY>`.
 */
function absoluteUrl(href: string, pageUrl: string): string {
  const h = href.trim();
  if (/^https?:\/\//i.test(h)) return h;
  const origin = (pageUrl.match(/^(https?:\/\/[^/?#]+)/i) ?? [])[1];
  if (!origin) throw new Error('no origin to resolve against');
  if (h.startsWith('//')) return 'https:' + h;
  if (h.startsWith('/')) return origin + h;
  // The landing page is <origin>/get.php?md5=…, so a bare "get.php?…" belongs at the origin root.
  return origin + '/' + h;
}
