import { BookResult, SearchOptions } from '../types';

// Multiple mirrors; we fall through on failures.
const MIRRORS = ['https://libgen.li', 'https://libgen.is', 'https://libgen.rs'];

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

export async function searchLibGen(
  query: string,
  options: SearchOptions = {},
): Promise<BookResult[]> {
  const { limit = 20, timeoutMs = 10000, signal } = options;
  const trimmed = query.trim();
  if (!trimmed) return [];

  const encoded = encodeURIComponent(trimmed);
  let lastError: unknown = null;

  for (const mirror of MIRRORS) {
    try {
      const url = `${mirror}/index.php?req=${encoded}&res=25&view=simple`;
      const response = await fetchWithTimeout(
        url,
        {
          method: 'GET',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
               '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'text/html',
          },
        },
        timeoutMs,
        signal,
      );

      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status} from ${mirror}`);
        continue;
      }

      const html = await response.text();
      const parsed = parseLibGenHtml(html, mirror).slice(0, limit);
      if (parsed.length > 0) return parsed;
    } catch (err) {
      lastError = err;
    }
  }

  if (lastError) console.warn('LibGen search failed:', lastError);
  return [];
}
