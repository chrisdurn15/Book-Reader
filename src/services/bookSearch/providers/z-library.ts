import { BookResult, SearchOptions } from '../types';

interface ZLibConfig {
  baseUrl: string;
  cookie?: string;
  userAgent?: string;
}

let config: ZLibConfig | null = null;

/** Call once at app startup with your personal Z-Library domain + cookie. */
export function setZLibraryConfig(cfg: ZLibConfig) {
  config = { ...cfg, baseUrl: cfg.baseUrl.replace(/\/$/, '') };
}

export function isZLibraryConfigured(): boolean {
  return !!config?.baseUrl;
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

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

interface ZLibBook {
  id?: string | number;
  title?: string;
  author?: string;
  year?: string | number;
  language?: string;
  extension?: string;
  filesize?: number;
  cover?: string;
  href?: string;
  hash?: string;
}

export async function searchZLibrary(
  query: string,
  options: SearchOptions = {},
): Promise<BookResult[]> {
  if (!config) {
    console.warn('Z-Library not configured. Call setZLibraryConfig() first.');
    return [];
  }

  const { limit = 20, timeoutMs = 12000, signal } = options;
  const trimmed = query.trim();
  if (!trimmed) return [];

  const form = new URLSearchParams();
  form.append('message', trimmed);
  form.append('limit', String(limit));

  try {
    const response = await fetchWithTimeout(
      `${config.baseUrl}/eapi/book/search`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': config.userAgent ?? 'Mozilla/5.0 (compatible; BookReader/1.0)',
          Accept: 'application/json',
          ...(config.cookie ? { Cookie: config.cookie } : {}),
        },
        body: form.toString(),
      },
      timeoutMs,
      signal,
    );

    if (!response.ok) {
      console.warn(`Z-Library EAPI HTTP ${response.status}`);
      return [];
    }

    const data: { books?: ZLibBook[] } | null = await response
      .json()
      .catch(() => null);
    if (!data || !Array.isArray(data.books)) return [];

    return data.books.slice(0, limit).map<BookResult>((book) => ({
      id: `zlibrary:${book.hash ?? book.id ?? book.title ?? ''}`,
      title: book.title ?? '',
      author: book.author ?? '',
      year: book.year ? String(book.year) : undefined,
      language: book.language,
      extension: book.extension,
      size: book.filesize ? formatBytes(book.filesize) : undefined,
      coverUrl: book.cover,
      detailUrl: book.href ? `${config!.baseUrl}${book.href}` : undefined,
      source: 'zlibrary',
    }));
  } catch (err) {
    console.warn('Z-Library search failed:', err);
    return [];
  }
}
