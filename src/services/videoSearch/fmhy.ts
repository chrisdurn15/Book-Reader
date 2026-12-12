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
import { Episode, VideoItem, VideoResult, type SearchMode } from '../archiveVideo';

export type VideoSource = 'archive' | 'commons' | 'fmhy';

// Where the extractor listens. The default is loopback because the native launcher is meant to start
// it on the device; that cannot work on iOS (nothing there can spawn Python), so point it at the
// machine running `python fmhy-extractor/run.py` with
// `EXPO_PUBLIC_FMHY_API_URL=http://<dev-machine-ip>:8799 npx expo start --dev-client`.
// Only EXPO_PUBLIC_* variables are inlined by Metro; a bare FMHY_API_URL is undefined at runtime.
const API = (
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
export async function searchFmhy(
  query: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<{ results: VideoResult[]; total: number; info: string }> {
  if (!query.trim()) return { results: [], total: 0, info: '' };
  try {
    const r = await fetch(`${API}/search?q=${encodeURIComponent(query)}&limit=${limit}`, {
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
        id: x.title.replace(/[^a-z0-9]+/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').toLowerCase() || query,
        title: x.title || query,
        year: x.year,
        runtime: '',
        publicDomain: false,
        thumb: '',
        source: 'fmhy',
      })),
    };
  } catch {
    return { results: [], total: 0, info: 'fmhy extractor not running. Start it with `python fmhy-extractor/server.py`.' };
  }
}

// Open a frontsideo result: fetch its playable URLs, one per episode.
export async function loadFmhyItem(id: string, signal?: AbortSignal): Promise<{ item: VideoItem; mode: SearchMode }> {
  try {
    const r = await fetch(`${API}/result/${encodeURIComponent(id)}`, {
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
      key: `fmhy-${id}-${i}`,
      itemId: id,
      file: result.title || id,
      title: urls[i],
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
  } catch (e) {
    throw e;
  }
}
