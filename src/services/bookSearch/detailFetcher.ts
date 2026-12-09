import { getRandomUserAgent } from '../../constants/network';

export interface DetailResult {
  isValid: boolean;
  downloadUrl?: string;
  error?: string;
}

async function fetchWithTimeout(
  url: string,
  opts: RequestInit,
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
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function verifyDetailUrl(
  detailUrl: string,
  provider: 'libgen' | 'annas' | 'zlibrary',
  timeoutMs: number = 10000,
  signal?: AbortSignal,
): Promise<DetailResult> {
  try {
    const response = await fetchWithTimeout(
      detailUrl,
      {
        method: 'GET',
        headers: { Accept: 'text/html' },
      },
      timeoutMs,
      signal,
    );

    if (!response.ok) {
      return { isValid: false, error: `HTTP ${response.status}` };
    }

    const html = await response.text();

    if (provider === 'libgen') {
      // LibGen simple view often has a "Download" button or link
      // We search for links that look like direct downloads
      const downloadRe = /href="([^"]*?)(?:\.pdf|\.epub|\.mobi|\.azw3|[^"]*?get\.php|[^"]*?ads\.php|[^"]*?torrents?\.php)/i;
      const hrefs = html.match(/href="([^"]*)"/g);
      if (hrefs) {
        for (const hrefStr of hrefs) {
          const href = hrefStr.match(/href="([^"]*)"/)?.[1];
          if (href && /get\.php|torrents?\.php/.test(href)) {
            return { isValid: true, downloadUrl: href };
          }
        }
      }
    } else if (provider === 'annas') {
      // Anna's Archive has a clear download button
      const downloadBtnMatch = html.match(/<a[^>]*href="([^"]*)"[^>]*>.*Download.*<\/a>/i);
      if (downloadBtnMatch?.[1]) {
        return { isValid: true, downloadUrl: downloadBtnMatch[1] };
      }
    }

    return { isValid: true, downloadUrl: detailUrl }; // Fallback to the detail page itself
  } catch (err) {
    return { isValid: false, error: String(err) };
  }
}
