// Intro and credits timestamps, from community data.
//
// WHERE THE DATA COMES FROM, measured rather than assumed:
//
//   IntroDB   https://api.introdb.app/segments?imdb_id=tt0944947&season=1&episode=1
//             → { intro, recap, outro, post_credits } with start_sec/end_sec, plus confidence and
//               submission_count. Keyless for reads, crowdsourced, ODbL. Measured: GoT S1E1 has an `outro` but no
//               `intro`; The Matrix has an `outro` only. Coverage is real but uneven, so every window is optional.
//
// The API is keyed by **IMDb id** while this app is keyed by TMDB, so the first step is the TMDB mirror's
// `/external_ids`, which does send `Access-Control-Allow-Origin: *`.
//
// Two facts decide where the fetch happens:
//
//   - `api.introdb.app` answers with `Access-Control-Allow-Origin: https://introdb.app`, so **a browser may not call
//     it** — the web build goes through `tools/web-proxy`, which already exists for exactly this class of problem.
//   - A phone has no same-origin policy, so it calls it directly.
//
// Nothing here is load-bearing: no segments, a proxy that is down, an unlisted episode — all mean the buttons simply
// do not appear. A skip button is a convenience, and a missing convenience must never become a broken player.

import { webProxyBase } from './webProxy';

const MIRROR = 'https://db.wecollege.net/3';
const SEGMENTS = 'https://api.introdb.app/segments';

export type SkipWindow = { start: number; end: number };

export type SkipSegments = {
  /** Titles sequence, usually 20–90 s in. Null when nobody has submitted one. */
  intro: SkipWindow | null;
  /** End credits, where "next episode" becomes worth offering. */
  outro: SkipWindow | null;
};

/** A window shorter than this is not worth a button — a three-second "skip" is noise. */
const MIN_WINDOW_SEC = 4;
/**
 * Upper bounds, because the data is crowdsourced and not always sane.
 *
 * Measured over eight well-known episodes: coverage is real (The Office 0–31 s, Friends 0–47 s, Game of Thrones
 * 6–109 s, Rick and Morty 128–160 s) but noisy — Stranger Things S1E1 carries an "intro" at 505 s, which is eight
 * minutes into the episode. A title sequence longer than two and a half minutes is not a title sequence, and a
 * credit roll longer than fifteen minutes is not a credit roll, so those are dropped rather than offered.
 */
const MAX_INTRO_SEC = 150;
const MAX_OUTRO_SEC = 900;

const segmentCache = new Map<string, SkipSegments | null>();
const imdbCache = new Map<string, string | null>();

/** Null is a real answer here, cached as firmly as a hit: an unlisted episode stays unlisted for the session. */
async function imdbIdFor(tmdbId: string, kind: 'tv' | 'movie'): Promise<string | null> {
  const key = kind + ':' + tmdbId;
  if (imdbCache.has(key)) return imdbCache.get(key) ?? null;
  let found: string | null = null;
  try {
    const response = await fetch(`${MIRROR}/${kind}/${tmdbId}/external_ids`, { headers: { Accept: 'application/json' } });
    const body = response.ok ? ((await response.json()) as { imdb_id?: unknown }) : null;
    const candidate = typeof body?.imdb_id === 'string' ? body.imdb_id : '';
    if (/^tt\d{5,}$/.test(candidate)) found = candidate;
  } catch {
    found = null;
  }
  imdbCache.set(key, found);
  return found;
}

/** Accepts either units, because the API reports both and either may be the one that is populated. */
function toWindow(raw: unknown, maxSec: number): SkipWindow | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { start_sec?: unknown; end_sec?: unknown; start_ms?: unknown; end_ms?: unknown };
  const startSec = Number(record.start_sec ?? (record.start_ms != null ? Number(record.start_ms) / 1000 : NaN));
  const endSec = Number(record.end_sec ?? (record.end_ms != null ? Number(record.end_ms) / 1000 : NaN));
  // A window that does not end is not a skip: there is nowhere to skip to.
  if (!Number.isFinite(endSec) || endSec <= 0) return null;
  // A null start means "from the beginning of the media", which is how the API reports an intro at 0.
  const start = Number.isFinite(startSec) && startSec > 0 ? startSec : 0;
  const length = endSec - start;
  if (length < MIN_WINDOW_SEC || length > maxSec) return null;
  return { start, end: endSec };
}

export async function fetchSkipSegments(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<SkipSegments | null> {
  // A film has no season; anything with a season is an episode. That is the same distinction the API wants.
  const isMovie = season == null || episode == null;
  const cacheKey = tmdbId + '|' + (isMovie ? 'movie' : season + 'x' + episode);
  if (segmentCache.has(cacheKey)) return segmentCache.get(cacheKey) ?? null;

  const imdb = await imdbIdFor(tmdbId, isMovie ? 'movie' : 'tv');
  if (!imdb) {
    segmentCache.set(cacheKey, null);
    return null;
  }

  const query =
    'imdb_id=' +
    encodeURIComponent(imdb) +
    (isMovie ? '&is_movie=true' : '&season=' + season + '&episode=' + episode);

  let body: { intro?: unknown; outro?: unknown } | null = null;
  try {
    // In a browser the API refuses the origin, so the local proxy makes the request. On a phone it is a plain fetch.
    const response = webProxyBase
      ? await fetch(webProxyBase + '/intro?' + query)
      : await fetch(SEGMENTS + '?' + query, { headers: { Accept: 'application/json' } });
    body = response.ok ? ((await response.json()) as { intro?: unknown; outro?: unknown }) : null;
  } catch {
    body = null;
  }

  const resolved: SkipSegments | null = body
    ? { intro: toWindow(body.intro, MAX_INTRO_SEC), outro: toWindow(body.outro, MAX_OUTRO_SEC) }
    : null;
  segmentCache.set(cacheKey, resolved);
  if (resolved) {
    console.log(
      '[intro] ' + imdb + ' intro=' + (resolved.intro ? resolved.intro.start + '–' + resolved.intro.end : 'none') +
        ' outro=' + (resolved.outro ? resolved.outro.start + '–' + resolved.outro.end : 'none'),
    );
  }
  return resolved;
}
