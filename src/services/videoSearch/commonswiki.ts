// Video search, episode lists and streamable/downloadable URLs from Wikimedia Commons.
//
// Commons is the video counterpart to the Internet Archive source: every file uploaded to
// Wikipedia/Wikimedia lives here, indexed and full-text searchable, with Creative Commons /
// public-domain licensing. Unlike the archive, every file has a permanent CDN URL on
// upload.wikimedia.org, so a search hit can be streamed and downloaded without a second call.
//
// The API is the MediaWiki Action API. Requests are made with `origin=*` so Wikimedia does not
// challenge the phone with its anti-bot wall (it does for other clients).

import { getRandomUserAgent } from '../../constants/network';
import { VideoItem, VideoResult, type Episode } from '../archiveVideo';

export type VideoSource = 'archive' | 'commons' | 'fmhy';

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const PAGE_SIZE = 20;

// A small throttle so a rapid burst of taps does not trip Wikimedia's bot challenge.
const COOLDOWN_MS = 60_000;
const mirrorHealth: Record<string, number> = {};

function markDown(m: string): void {
  mirrorHealth[m] = Date.now() + COOLDOWN_MS;
}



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
    const r = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': getRandomUserAgent(), ...headers },
    });
    if (!r.ok) markDown(url);
    return r;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

interface WikiSearchDoc {
  ns: number;
  title: string;
  pageid: number;
  size: number;
  snippet: string;
}
interface WikiSearchInfo {
  totalhits: number;
}
interface WikiSearchQuery {
  search: WikiSearchDoc[];
  searchinfo: WikiSearchInfo;
}
interface WikiImageInfo {
  title: string;
  url: string;
  thumburl?: string;
  mime: string;
  size: number;
  ext: string;
  missing: boolean;
  extmetadata?: Record<string, { value?: string }>;
}
interface WikiImageInfoQuery {
  pages: Record<string, WikiImageInfo>;
}
interface WikiSearchResponse {
  query: WikiSearchQuery;
}
interface WikiImageInfoResponse {
  query: WikiImageInfoQuery;
}

// The MediaWiki API returns JSON typed as unknown until we narrow it; this helper does that once.
function wiki<T>(v: unknown): T {
  if (v && typeof v === 'object') return v as unknown as T;
  throw new Error('Wikimedia Commons sent an unexpected reply.');
}

async function getJson(url: string, ms = 20000, signal?: AbortSignal): Promise<unknown> {
  const r = await fetchWithTimeout(url, ms, signal);
  if (!r.ok) throw new Error('Wikimedia Commons returned HTTP ' + r.status + '.');
  const body = await r.text();
  try {
    return JSON.parse(body);
  } catch {
    throw new Error('Wikimedia Commons sent a reply that is not JSON: ' + body.slice(0, 120).replace(/\s+/g, ' '));
  }
}


function collapseQuery(q: string): string {
  return q.replace(/\s+/g, ' ').trim();
}

// "File: The General (1926).webm" -> "The General (1926).webm" (original filename, with spaces).
function originalFileName(title: string): string {
  return title.replace(/^File:\s*/, '').trim();
}

// The imageinfo URL carries a ?utm_source=... tracking string; strip it so the stream/download
// starts from a clean CDN link.
function cleanUrl(url: string): string {
  return url.split('?')[0];
}


export async function searchCommons(query: string, page = 1): Promise<{ results: VideoResult[]; total: number }> {
  const terms = collapseQuery(query);
  const params = [
    'action=query',
    'format=json',
    'list=search',
    'srnamespace=6',
    // Video files only: the File namespace also holds images, sounds and documents, and a full-text
    // search for a film title matched plenty of those.
    'srsearch=' + encodeURIComponent('filetype:video ' + terms),
    'srlimit=' + PAGE_SIZE,
    'sroffset=' + (page - 1) * PAGE_SIZE,
    'origin=*',
    'formatversion=2',
  ].join('&');
  const json = await getJson(COMMONS_API + '?' + params);
  const parsed = wiki<WikiSearchResponse>(json);
  const docs: WikiSearchDoc[] = parsed.query.search || [];
  const total = Number(parsed.query.searchinfo.totalhits || 0);
  // A still for every card, in one batched call; a failure here only leaves the cards without pictures.
  let info: Record<string, WikiImageInfo> = {};
  try {
    info = await imageInfo(docs.map((d) => d.title), 240);
  } catch {
    info = {};
  }
  return {
    total,
    results: docs.map((d) => ({
      id: 'commons:' + String(d.pageid),
      title: originalFileName(d.title),
      year: '',
      runtime: '',
      publicDomain: true,
      thumb: info[d.title]?.thumburl ?? '',
    })),
  };
}

// Batch metadata for every title in one API call. `alltitles` accepts a `|`-joined list and returns
// the ones that exist; missing ones come back with an empty page.
async function imageInfo(titles: string[], thumbWidth = 0): Promise<Record<string, WikiImageInfo>> {
  const encoded = titles.map((t) => encodeURIComponent(t)).join('|');
  const url =
    COMMONS_API +
    '?action=query&format=json&prop=imageinfo&iiprop=url%7Cmime%7Csize%7Cextmetadata' +
    '&iiextmetadatafilter=ImageDescription%7CArtist' +
    (thumbWidth ? '&iiurlwidth=' + thumbWidth : '') +
    '&titles=' +
    encoded +
    '&formatversion=2&origin=*';
  const json = await getJson(url);
  const parsed = wiki<WikiImageInfoResponse>(json);
  const out: Record<string, WikiImageInfo> = {};
  for (const [title, page] of Object.entries(parsed.query.pages)) {
    if (!page || page.missing) continue;
    out[title] = page;
  }
  return out;
}

export async function loadCommonsItem(id: string): Promise<VideoItem> {
  const shortId = id.replace(/^commons:/, '');
  const encoded = encodeURIComponent(shortId);

  const info = await imageInfo(['File:' + encoded], 480);
  const meta = info['File:' + encoded];
  if (!meta) throw new Error('This video was not found on Wikimedia Commons.');

  const fileBase = originalFileName(meta.title);
  const streamUrl = cleanUrl(meta.url);
  const size = meta.size ? Number(meta.size) : null;

  const title = fileBase.replace(/\.[^.]+$/, '').replace(/\([^\)]*\)/, '').trim();

  const episodes: Episode[] = [{
    key: 'commons:' + shortId + ':' + fileBase,
    itemId: shortId,
    file: fileBase,
    title,
    season: null,
    episode: null,
    url: streamUrl,
    size,
    seconds: null,
  }];

  // The description comes back from MediaWiki as HTML: the tags go, the words stay.
  const rawDescription = String(meta.extmetadata?.ImageDescription?.value ?? '');
  const description = rawDescription
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    id: shortId,
    title: episodes[0].title,
    year: '',
    description,
    publicDomain: true,
    thumb: meta.thumburl ?? '',
    episodes,
  };
}

