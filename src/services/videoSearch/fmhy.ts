// Frontsideo search via the background extractor: renders a frontsideo page in a headless browser
// (Playwright), extracts the embed / direct stream URLs, and returns them to the app.
//
// This is the third-party source the user asked for: a more complete, actively-updated list of
// streamable content than the Internet Archive, because the frontsides pull from many upload
// sources (YouTube/Vimeo embeds and vidcloud/streamsb/etc. direct streams).
//
// The heavy lifting — the browser that bypasses the Cloudflare challenge — runs on the user's
// machine (or a dev server). This module just talks HTTP to that background process.

import { getRandomUserAgent } from '../../constants/network';
import { Episode, VideoItem, VideoResult, type SearchMode, type Want } from '../archiveVideo';
import { loadFmhyItemOnDevice, searchFmhyOnDevice } from './fmhyWebView';
import { episodeLabel, slugId } from './fmhyScrapeScripts';

export type VideoSource = 'archive' | 'commons' | 'fmhy' | 'moviebox' | 'live';

// Optional remote extractor (fmhy-extractor/server.py). When it is configured it is preferred: it
// walks the whole frontside list headlessly and is not interrupted by the user navigating away.
// Leave it unset and the hidden-WebView extractor in fmhyWebView.tsx runs instead, which needs no
// server and works identically on iOS and Android.
export const HAS_REMOTE_EXTRACTOR = Boolean(
  process.env.EXPO_PUBLIC_FMHY_API_URL ?? process.env.FMHY_API_URL,
);
const REMOTE_API = (
  process.env.EXPO_PUBLIC_FMHY_API_URL ??
  process.env.FMHY_API_URL ??
  'http://127.0.0.1:8799'
).replace(/\/$/, '');


export type FmhyResult = {
  source: string;
  title: string;
  year: string;
  urls: string[];
  provider: 'embed' | 'direct' | null;
};

export type FmhySearch = {
  ok: boolean;
  error?: string;
  sources: string[];
  results: FmhyResult[];
};

export type FmhyDetail = {
  ok: boolean;
  error?: string;
  id: string;
  title?: string;
  year?: string;
  source?: string;
  result?: FmhyResult;
};

// The extractor already returns the playable URLs, so a search hit is also its own playable item:
// each URL becomes an episode the player can choose. No separate episode list endpoint.
//
// Transport: the remote extractor when one is configured, otherwise the hidden on-device WebView.
export async function searchFmhy(
  query: string,
  limit = 5,
  signal?: AbortSignal,
  // Called with the results so far as each site answers, so the screen can show the first card while
  // the remaining sites are still being searched.
  onPartial?: (results: VideoResult[]) => void,
  // Shows, films, or whatever the sources have.
  want: Want = 'any',
): Promise<{ results: VideoResult[]; total: number; info: string }> {
  if (!query.trim()) return { results: [], total: 0, info: '' };
  if (HAS_REMOTE_EXTRACTOR) {
    try {
      return await searchFmhyRemote(query, limit, signal);
    } catch {
      // Remote is down or unreachable: the on-device browser is the fallback, not an error state.
    }
  }
  return searchFmhyOnDevice(query, limit, signal, onPartial, want);
}

async function searchFmhyRemote(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<{ results: VideoResult[]; total: number; info: string }> {
  const r = await fetch(`${REMOTE_API}/search?q=${encodeURIComponent(query)}&limit=${limit}`, {
    signal,
    headers: { Accept: 'application/json', 'User-Agent': getRandomUserAgent() },
  });
  if (!r.ok) throw new Error('fmhy extractor returned HTTP ' + r.status + '.');
  const data = (await r.json()) as FmhySearch;
  if (!data.ok) throw new Error('fmhy extractor: ' + (data.error ?? 'bad reply'));
  return {
    total: data.results.length,
    info: 'Searched "' + query.trim() + '" on frontsides.',
    results: data.results.map((x: FmhyResult) => ({
      id: slugId(x.title || query, query),
      title: x.title || query,
      year: x.year,
      runtime: '',
      publicDomain: false,
      thumb: '',
      source: 'fmhy',
    })),
  };
}

// Open a frontsideo result: fetch its playable URLs, one per episode.
export async function loadFmhyItem(id: string, signal?: AbortSignal): Promise<{ item: VideoItem; mode: SearchMode }> {
  if (HAS_REMOTE_EXTRACTOR) {
    try {
      return await loadFmhyItemRemote(id, signal);
    } catch {
      // Fall through to the on-device browser.
    }
  }
  const item = await loadFmhyItemOnDevice(id);
  return { item, mode: 'title' };
}

async function loadFmhyItemRemote(id: string, signal?: AbortSignal): Promise<{ item: VideoItem; mode: SearchMode }> {
  const r = await fetch(`${REMOTE_API}/result/${encodeURIComponent(id)}`, {
    signal,
    headers: { Accept: 'application/json', 'User-Agent': getRandomUserAgent() },
  });
  if (!r.ok) throw new Error('fmhy extractor returned HTTP ' + r.status + '.');
  const data = (await r.json()) as FmhyDetail;
  if (!data.ok) throw new Error('fmhy extractor: ' + (data.error ?? 'bad reply'));
  const result = data.result;
  if (!result) throw new Error('fmhy extractor: no playable URLs.');
  const urls = result.urls || [];
  // One episode per playable link so the player can switch embed/direct.
  const episodes: Episode[] = urls.map((url: string, i: number) => ({
    key: `fmhy:${id}:${i}`,
    itemId: id,
    file: result.title || id,
    title: episodeLabel(url, i),
    season: null,
    episode: null,
    url,
    size: null,
    seconds: null,
  }));
  const item: VideoItem = {
    id: id,
    title: result.title || id,
    year: result.year,
    description: `From frontsideo "${result.source}".`,
    publicDomain: false,
    episodes,
  };
  return { item, mode: 'title' };
}
