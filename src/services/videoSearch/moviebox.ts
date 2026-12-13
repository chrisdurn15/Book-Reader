// MovieBox's guest web tier: the catalogue behind every frontside, reachable with no browser and no API
// key (see SOURCE-CATALOGUE.md). One GET buys a guest JWT, after which search, detail and play all answer.
//
// What it costs: the guest tier only fills in the 360p `url`; the higher qualities are listed with their
// size and duration but no address. That is still a complete, playable path — and VidLink/VixSrc give the
// high qualities for the same files when a TMDB id is known.

const BASE = 'https://h5-api.aoneroom.com/wefeed-h5api-bff';
const ORIGIN = 'https://movieboxhd.net';
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export type MovieBoxHit = {
  subjectId: string;
  detailPath: string;
  title: string;
  year: string;
  poster: string;
  description: string;
  rating: string;
  kind: 'movie' | 'show';
};

export type MovieBoxDetail = {
  subjectId: string;
  title: string;
  poster: string;
  description: string;
  // Every season with the number of episodes the catalogue actually has.
  seasons: { season: number; episodes: number }[];
};

export type MovieBoxStream = { url: string; durationSeconds?: number; sizeBytes?: number };

let guestToken = '';
// An app-stable id is not required, but it must not change per request.
const AID = 'bookreader-' + Math.random().toString(36).slice(2, 10);

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': UA,
    Accept: 'application/json',
    Origin: ORIGIN,
    Referer: ORIGIN + '/',
    'x-u-aid': AID,
    'x-client-info': '{"timezone":"America/New_York"}',
    'x-request-lang': 'en',
    'x-vip-restrict': '1',
    'x-no-high-risk-restrict': '0',
    ...extra,
  };
}

async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string; referer?: string } = {},
): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const r = await fetch(BASE + path, {
      method: init.method ?? 'GET',
      signal: controller.signal,
      headers: headers({
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.token ? { Authorization: 'Bearer ' + init.token, Cookie: 'token=' + init.token } : {}),
        ...(init.referer ? { Referer: init.referer } : {}),
      }),
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One GET buys a guest token; it is reused until it stops being accepted. */
async function token(): Promise<string> {
  if (guestToken) return guestToken;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const r = await fetch(BASE + '/country-code', { signal: controller.signal, headers: headers() });
    // The JWT arrives either as a cookie or in the x-user header; both are used by their own clients.
    const cookie = r.headers.get('set-cookie') || '';
    const fromCookie = /token=([^;,\s]+)/.exec(cookie);
    if (fromCookie) guestToken = fromCookie[1];
    if (!guestToken) {
      const xUser = r.headers.get('x-user') || '';
      const match = /"token"\s*:\s*"([^"]+)"/.exec(decodeURIComponent(xUser));
      if (match) guestToken = match[1];
    }
    if (!guestToken) {
      const json = await r.json().catch(() => null);
      guestToken = String(json?.data?.token ?? '');
    }
    return guestToken;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

function yearOf(value: unknown): string {
  const m = String(value ?? '').match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : '';
}

/** Search by title. Every hit already carries a poster and a description, so a card needs nothing else. */
export async function searchMovieBox(query: string): Promise<MovieBoxHit[]> {
  const jwt = await token();
  const answer = await call('/subject/search', {
    method: 'POST',
    body: { keyword: query, page: 1, perPage: 28, subjectType: 0 },
    token: jwt,
  });
  const data = answer?.data ?? {};
  const items: any[] = data.items ?? data.subjects ?? data.results ?? [];
  const hits: MovieBoxHit[] = [];
  for (const raw of items) {
    const subject = raw?.subject ?? raw;
    const subjectId = String(subject?.subjectId ?? '');
    if (!subjectId) continue;
    hits.push({
      subjectId,
      detailPath: String(raw?.detailPath ?? subject?.detailPath ?? ''),
      title: String(subject?.title ?? '').trim(),
      year: yearOf(subject?.releaseDate ?? subject?.year),
      poster: String(subject?.cover?.url ?? ''),
      description: String(subject?.description ?? ''),
      rating: String(subject?.imdbRatingValue ?? subject?.rating ?? ''),
      kind: Number(subject?.subjectType) === 1 ? 'movie' : 'show',
    });
  }
  return hits;
}

/** One detail call gives every season and its episode count — the complete list, not one season. */
export async function movieBoxDetail(subjectId: string, detailPath = ''): Promise<MovieBoxDetail | null> {
  const jwt = await token();
  const query = detailPath ? `?detailPath=${encodeURIComponent(detailPath)}` : `?subject_id=${encodeURIComponent(subjectId)}`;
  const answer = await call('/detail' + query, { token: jwt });
  const data = answer?.data ?? {};
  const subject = data.subject ?? {};
  const seasons: { season: number; episodes: number }[] = [];
  for (const s of data?.resource?.seasons ?? []) {
    const season = Number(s?.se);
    const episodes = Number(s?.maxEp);
    if (Number.isFinite(season) && Number.isFinite(episodes) && episodes > 0) seasons.push({ season, episodes });
  }
  if (seasons.length === 0) return null;
  seasons.sort((a, b) => a.season - b.season);
  return {
    subjectId,
    title: String(subject.title ?? '').trim(),
    poster: String(subject?.cover?.url ?? data?.metadata?.image ?? ''),
    description: String(data?.metadata?.description ?? subject.description ?? ''),
    seasons,
  };
}

/**
 * The stream for one episode. The play call answers with an empty `streams` list unless the referer is the
 * play page itself — the token is irrelevant, the referer is not. Only the 360p entry carries a URL on the
 * guest tier; the rest are listed with size and duration, which is still the ad-versus-episode evidence.
 */
export async function movieBoxPlay(
  subjectId: string,
  detailPath: string,
  season: number,
  episode: number,
): Promise<MovieBoxStream | null> {
  const jwt = await token();
  const path =
    '/subject/play?subjectId=' +
    encodeURIComponent(subjectId) +
    '&se=' +
    season +
    '&ep=' +
    episode +
    '&detailPath=' +
    encodeURIComponent(detailPath) +
    '&streamSignType=1';
  const referer =
    ORIGIN + '/play/' + detailPath + '?id=' + subjectId + '&page_from=search_detail&type=/movie/detail';
  const answer = await call(path, { token: jwt, referer });
  const data = answer?.data ?? {};
  const streams: any[] = data.streams ?? [];
  const playable = streams.filter((s) => typeof s?.url === 'string' && /^https?:\/\//i.test(s.url));
  // Highest size first: the guest tier fills one URL and the rest are empty, so this picks the real one.
  playable.sort((a, b) => Number(b?.size ?? 0) - Number(a?.size ?? 0));
  const best = playable[0];
  if (!best) return null;
  return {
    url: best.url,
    durationSeconds: Number(best.duration) || undefined,
    sizeBytes: Number(best.size) || undefined,
  };
}

/** The play page URL this app stores for one episode, and the way back to its parts. */
export function movieBoxEpisodeUrl(subjectId: string, detailPath: string, season: number, episode: number): string {
  return (
    ORIGIN + '/play/' + (detailPath || 'x') + '?id=' + subjectId + '&se=' + season + '&ep=' + episode + '&page_from=search_detail'
  );
}

/** True when this row is a MovieBox episode rather than a frontside page. */
export function isMovieBoxUrl(url: string): boolean {
  return /^https?:\/\/movieboxhd\.net\/play\//i.test(String(url ?? ''));
}

/** A result card for the search list: a title, a picture, a year, a rating and what it is. */
export function movieBoxResult(hit: MovieBoxHit) {
  return {
    // The detail path travels with the id: the play call only answers with that path as its referer.
    id: 'mb:' + hit.subjectId + ':' + hit.detailPath,
    title: hit.title,
    year: hit.year,
    runtime: '',
    publicDomain: false,
    thumb: hit.poster,
    kind: hit.kind,
    source: 'MovieBox',
  };
}

/** Splits a stored id back into its subject and detail path. */
export function parseMovieBoxId(id: string): { subjectId: string; detailPath: string } | null {
  const m = /^mb:(\d+):(.*)$/.exec(String(id ?? ''));
  if (!m) return null;
  return { subjectId: m[1], detailPath: m[2] };
}

export function parseMovieBoxUrl(url: string): { subjectId: string; detailPath: string; season: number; episode: number } | null {
  const m = /^https?:\/\/movieboxhd\.net\/play\/([^/?#]*)\?id=(\d+)[^#]*?(?:&|\?)se=(\d+)[^#]*?ep=(\d+)/i.exec(url);
  if (!m) return null;
  return { detailPath: m[1] === 'x' ? '' : m[1], subjectId: m[2], season: Number(m[3]), episode: Number(m[4]) };
}
