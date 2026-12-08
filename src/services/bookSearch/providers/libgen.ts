import { BookResult, SearchOptions } from '../types';

const html = await response.text();
console.log('[LibGen] html length:', html.length); // should be > 10_000 for a real page
const parsed = parseLibGenHtml(html, mirror).slice(0, limit);

const MIRRORS = ['https://libgen.li', 'https://libgen.is', 'https://libgen.rs'];
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const FAILURE_COOLDOWN_MS = 60_000;
const mirrorHealth = new Map<string, number>(); // mirror -> "don't retry until"

function isHealthy(m: string) {
  return Date.now() >= (mirrorHealth.get(m) ?? 0);
}
function markDown(m: string) {
  mirrorHealth.set(m, Date.now() + FAILURE_COOLDOWN_MS);
}
function markUp(m: string) {
  mirrorHealth.delete(m);
}

async function fetchWithTimeout(
  url: string,
  opts: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onAbort);
  try {
    return await fetch(url, { ...opts, signal: controller.signal });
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

function parseLibGenHtml(html: string, baseUrl: string): BookResult[] {
  const results: BookResult[] = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(html))) {
    const rowHtml = rowMatch[1];
    const md5Match = rowHtml.match(/md5=([a-f0-9]{32})/i);
    if (!md5Match) continue;
    const md5 = md5Match[1];

    const cells: string[] = [];
    const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowHtml))) cells.push(cellMatch[1]);
    if (cells.length < 5) continue;

    const titleCell = cells.find((c) => /<a[^>]+href="[^"]*md5=/.test(c));
    if (!titleCell) continue;

    const titleMatch = titleCell.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    const title = titleMatch ? stripTags(titleMatch[1]) : '';

    const authorMatch = titleCell.match(/<br[^>]*\/?>([\s\S]*?)(?:<|$)/i);
    const author = authorMatch ? stripTags(authorMatch[1]) : '';

    results.push({
      id: `libgen:${md5}`,
      title,
      author,
      year: cells[3] ? stripTags(cells[3]) : undefined,
      language: cells[4] ? stripTags(cells[4]) : undefined,
      size: cells[6] ? stripTags(cells[6]) : undefined,
      extension: cells[7] ? stripTags(cells[7]) : undefined,
      detailUrl: `${baseUrl}/book/index.php?md5=${md5}`,
      source: 'libgen',
    });
  }
  return results;
}

async function fetchOneMirror(
  mirror: string,
  encodedQuery: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<BookResult[]> {
  const url = `${mirror}/index.php?req=${encodedQuery}&res=25&view=simple`;
  const response = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' },
    },
    timeoutMs,
    signal,
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  if (html.length < 2000) {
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

  // Skip mirrors that failed within the last minute, but never skip all of them.
  let candidates = MIRRORS.filter(isHealthy);
  if (candidates.length === 0) candidates = [...MIRRORS];

  const outcomes = await Promise.all(
    candidates.map(async (mirror) => {
      try {
        const results = await fetchOneMirror(mirror, encoded, timeoutMs, signal);
        markUp(mirror);
        return { mirror, results };
      } catch (err) {
        console.warn(`[LibGen] ${mirror} failed:`, (err as Error).message);
        markDown(mirror);
        return { mirror, results: [] as BookResult[] };
      }
    }),
  );

  // Merge + dedupe by id (which is `libgen:<md5>`).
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
