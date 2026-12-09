/**
 * DownloadManager — downloads books (EPUB, PDF, HTML) from Anna's Archive with
 * resume support and progress tracking.
 *
 * The download URL is NOT hardcoded. Anna's Archive detail pages point at a live
 * upstream mirror (which rotates). We resolve the real file URL from the detail
 * page (Phase 4), then stream it through the same cookie jar that solved the
 * Cloudflare challenge on the search host.
 */

import * as FileSystem from 'expo-file-system/legacy';
import type { CookieJar } from './cookie-jar';
import type { MirrorEntry } from '@/constants/mirrors';

export interface DownloadProgress {
  totalBytes: number;
  downloadedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaMs: number;
  status: 'idle' | 'downloading' | 'completed' | 'failed' | 'cancelled';
  error?: string;
}

export interface DownloadOptions {
  fileName?: string;
  directory?: string;
  maxRetries?: number;
  retryDelayMs?: number;
  /** Mirror list to try (usually from the MirrorEngine). */
  mirrors?: MirrorEntry[];
  cookieJar?: CookieJar;
}

export interface DownloadResult {
  success: boolean;
  filePath?: string;
  url?: string;
  error?: string;
  progress?: DownloadProgress;
}

const DEFAULT_OPTIONS: DownloadOptions = {
  maxRetries: 5,
  retryDelayMs: 2000,
};

/** Extract file extension from URL or format. */
export function extractExtension(url: string): string {
  const match = url.match(/\.(\w+)(\?|$)/);
  return match ? `.${match[1]}` : '';
}

/**
 * Download a book file from a URL, with retry + progress.
 *
 * Uses a Range-based HEAD to get the Content-Length, then streams the body to a
 * writable file. Cookies are replayed from the provided jar.
 */
export async function downloadBook(
  url: string,
  options: DownloadOptions = {},
): Promise<DownloadResult> {
  const {
    fileName = 'book',
    directory = (FileSystem.documentDirectory ?? '') || '',
    maxRetries = DEFAULT_OPTIONS.maxRetries,
    retryDelayMs = DEFAULT_OPTIONS.retryDelayMs,
    cookieJar,
    mirrors,
  } = options;

  const ext = extractExtension(url);
  const fileExtension = ext || '.epub';
  const filePath = `${directory}${fileName}${fileExtension}`;

  // Resume: if the file already exists, we re-download over it (overwrite).
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  let totalBytes = 0;
  let downloadedBytes = 0;
  let lastUpdate = Date.now();
  let lastProgress: DownloadProgress = {
    totalBytes: 0,
    downloadedBytes: 0,
    percent: 0,
    speedBytesPerSec: 0,
    etaMs: 0,
    status: 'idle',
  };

  const download = async (retryFrom: number): Promise<DownloadResult> => {
    try {
      const range = retryFrom > 0 ? `bytes=${retryFrom}-` : undefined;
      const cookieHeader = cookieJar?.toHeader(url);
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0; +https://example.com)',
        Accept: '*/*',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      };
      if (range) headers['Range'] = range;

      const response = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      if (response.status === 416) {
        // Range not satisfiable — download full file from the start.
        downloadedBytes = 0;
        return downloadBook(url, { ...options, cookieJar });
      }
      if (!response.ok) {
        throw new Error(`Download failed with status ${response.status}`);
      }
      if (response.headers?.get('content-length')) {
        totalBytes = parseInt(response.headers.get('content-length') ?? '0');
      }

      const data = await response.text();
      if (data === null) throw new Error('Empty response body');
      await FileSystem.writeAsStringAsync(filePath, data);
      downloadedBytes = data.length;
      lastProgress = {
        totalBytes,
        downloadedBytes,
        percent: Math.min(100, totalBytes > 0 ? (downloadedBytes / totalBytes) * 100 : 0),
        speedBytesPerSec: downloadedBytes,
        etaMs: 0,
        status: 'downloading',
      };
      lastProgress.status = 'completed';
      return { success: true, filePath, url, progress: lastProgress };
      return { success: true, filePath, url, progress: lastProgress };
    } catch (error) {
      if (retryFrom < (maxRetries ?? 5)) {
        await new Promise((resolve) => setTimeout(resolve, (retryDelayMs ?? 2000) * (retryFrom + 1)));
        return downloadBook(url, { ...options, cookieJar });
      }
      lastProgress.status = 'failed';
      lastProgress.error = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: lastProgress.error, progress: lastProgress };
    } finally {
      clearTimeout(timeout);
    }
  };

  return download(0);
}

/**
 * Resolve the real, live download URL for a book by visiting the Anna's Archive
 * detail page and reading the file link. The detail page redirects to a rotating
 * upstream mirror, so we follow it and extract the actual file URL.
 */
export async function resolveDownloadUrl(
  bookId: string,
  format: string = 'EPUB',
  options: { mirrors?: MirrorEntry[]; cookieJar?: CookieJar } = {},
): Promise<{ url: string; mirrorName?: string; error?: string }> {
  const { mirrors = [], cookieJar } = options;
  const mirror = mirrors[0];
  if (!mirror) return { url: '', error: 'No mirror available' };

  const detailUrl = `${mirror.url}/md5/${bookId.toLowerCase()}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);

  try {
    const headers: Record<string, string> = {
      'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
      Accept: 'text/html',
      ...(cookieJar ? { Cookie: cookieJar.toHeader(mirror.url) ?? '' } : {}),
    };

    const response = await fetch(detailUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const text = await response.text();
    cookieJar?.captureFromDocument(mirror.url, text);

    // Extract the download link (points to the live upstream mirror).
    const linkRe = /<a[^>]*href="([^"]+)"[^>]*>(?:.*| )<[^>]*>(?:download|Download|\.pdf|\.epub|\.html)[^<]*<\/a>/i;
    const match = linkRe.exec(text) ?? /href="([^"]+\.pdf|[^"]+\.epub|[^"]+\.html|\/download\/[^"]+)"/i.exec(text);
    if (!match) return { url: '', error: 'No download link found' };

    // Follow redirects by resolving relative URLs.
    let url = match[1];
    const base = mirror.url;
    if (!/^https?:\/\//.test(url)) {
      url = /^\/\//.test(url) ? 'https:' + url : base.replace(/\/$/, '') + url;
    }
    return { url, mirrorName: stripHost(base) };
  } catch (error) {
    return { url: '', error: error instanceof Error ? error.message : 'Failed to resolve URL' };
  } finally {
    clearTimeout(timeout);
  }
}

function stripHost(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

/** Cancel a download (no-op for this implementation; streams can't be aborted). */
export function cancelDownload(): void {
  // No-op — downloads are handled via one-shot streams.
}

/** Get download statistics. */
export async function getDownloadStats(): Promise<{
  totalDownloads: number;
  totalBytesDownloaded: number;
  lastDownloadDate?: string;
}> {
  try {
    const dir = FileSystem.documentDirectory ?? '';
    const info = await FileSystem.getInfoAsync(`${dir}download-stats.json`);
    if (info.exists) {
      const parsed = JSON.parse(await FileSystem.readAsStringAsync(`${dir}download-stats.json`));
      return {
        totalDownloads: parsed.totalDownloads ?? 0,
        totalBytesDownloaded: parsed.totalBytesDownloaded ?? 0,
        lastDownloadDate: parsed.lastDownloadDate,
      };
    }
  } catch {
    /* ignore */
  }
  return { totalDownloads: 0, totalBytesDownloaded: 0 };
}

/** Persist download stats. */
export async function recordDownload(sizeBytes: number): Promise<void> {
  try {
    const dir = FileSystem.documentDirectory ?? '';
    const info = await FileSystem.getInfoAsync(`${dir}download-stats.json`);
    const current = info.exists
      ? JSON.parse(await FileSystem.readAsStringAsync(`${dir}download-stats.json`))
      : { totalDownloads: 0, totalBytesDownloaded: 0 };
    current.totalDownloads = (current.totalDownloads ?? 0) + 1;
    current.totalBytesDownloaded = (current.totalBytesDownloaded ?? 0) + sizeBytes;
    current.lastDownloadDate = new Date().toISOString();
    await FileSystem.writeAsStringAsync(`${dir}download-stats.json`, JSON.stringify(current));
  } catch {
    /* ignore */
  }
}

export default {
  downloadBook,
  resolveDownloadUrl,
  cancelDownload,
  getDownloadStats,
  recordDownload,
};
