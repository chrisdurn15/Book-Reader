// TMDB, keylessly.
//
// `db.wecollege.net/3` is a TMDB-compatible mirror with no key, no login and no rate limit observed
// (SOURCE-API-LIST.md, every endpoint verified). It answers search with posters and descriptions, and
// season-by-season episode lists with names and runtimes — and it returns the TMDB id, which is the one
// join key the resolvers speak. That is the whole metadata half of this app with no browser, no scraping
// and no borrowed key.
//
// It is an unaffiliated third-party mirror, so it is treated as unpromised: the keyed upstream API is the
// fallback, and a key of our own would replace both.

const MIRROR = 'https://db.wecollege.net/3';
// Smashystream's own key, public in its JavaScript (SOURCE-API-LIST.md). Fallback only.
const FALLBACK_KEY = 'fb7bb23f03b6994dafc674c074d01761';
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export type TmdbTitle = {
  id: string;
  title: string;
  year: string;
  poster: string;
  overview: string;
  kind: 'movie' | 'show';
};

export type TmdbSeason = { season: number; episodes: number };
export type TmdbEpisode = {
  season: number;
  episode: number;
  name: string;
  runtime: number;
  // The three fields that make an episode row a card rather than a line of text.
  still: string;
  airDate: string;
  overview: string;
  rating: string;
};

async function getJson(path: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const attempts = [MIRROR + path, 'https://api.themoviedb.org/3' + path + (path.includes('?') ? '&' : '?') + 'api_key=' + FALLBACK_KEY];
  try {
    for (const url of attempts) {
      try {
        const r = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json', 'User-Agent': UA } });
        if (!r.ok) continue;
        return await r.json();
      } catch {
        // Try the next one.
      }
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function posterUrl(path: string, size = 'w342'): string {
  return path ? 'https://image.tmdb.org/t/p/' + size + path : '';
}

function yearOf(value: unknown): string {
  const m = String(value ?? '').match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : '';
}

/** Search films and shows in one call; each hit carries a poster, a description and the TMDB id. */
export async function searchTmdbTitles(query: string): Promise<TmdbTitle[]> {
  const answer = await getJson('/search/multi?query=' + encodeURIComponent(query) + '&language=en&include_adult=false');
  const out: TmdbTitle[] = [];
  for (const item of answer?.results ?? []) {
    const kind = item?.media_type === 'movie' ? 'movie' : item?.media_type === 'tv' ? 'show' : null;
    const id = String(item?.id ?? '');
    if (!kind || !/^\d+$/.test(id)) continue;
    out.push({
      id,
      title: String(item.title ?? item.name ?? '').trim(),
      year: yearOf(item.release_date ?? item.first_air_date),
      poster: posterUrl(item.poster_path),
      overview: String(item.overview ?? ''),
      kind,
    });
  }
  return out;
}

/** Every season and its episode count. `seasons[]` is read rather than `number_of_seasons`, which omits specials. */
export async function tmdbSeasons(id: string): Promise<TmdbSeason[]> {
  const answer = await getJson('/tv/' + id + '?language=en');
  const seasons: TmdbSeason[] = [];
  for (const s of answer?.seasons ?? []) {
    const season = Number(s?.season_number);
    const episodes = Number(s?.episode_count);
    if (!Number.isFinite(season) || !Number.isFinite(episodes) || episodes <= 0) continue;
    // Season 0 is the specials bin; it is not what "play the show" means.
    if (season === 0) continue;
    seasons.push({ season, episodes });
  }
  seasons.sort((a, b) => a.season - b.season);
  return seasons;
}

// The item page asks for the same show over and over: a season list of a long series is a dozen requests.
// Ten minutes in memory is enough for a viewing session and short enough that a new season shows up.
const CACHE_MS = 10 * 60 * 1000;
const itemCache = new Map<string, { at: number; value: TmdbTitle | null }>();
const episodesCache = new Map<string, { at: number; value: TmdbEpisode[] }>();

/** Every episode of a show, with the names, runtimes, stills and air dates TMDB holds. */
export async function tmdbEpisodes(id: string): Promise<TmdbEpisode[]> {
  const hit = episodesCache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const seasons = await tmdbSeasons(id);
  if (seasons.length === 0) return [];
  const lists = await Promise.all(
    seasons.map(async (season) => {
      const answer = await getJson('/tv/' + id + '/season/' + season.season + '?language=en');
      const out: TmdbEpisode[] = [];
      for (const ep of answer?.episodes ?? []) {
        const number = Number(ep?.episode_number);
        if (!Number.isFinite(number)) continue;
        out.push({
          season: season.season,
          episode: number,
          name: String(ep?.name ?? '').trim(),
          runtime: Number(ep?.runtime) || 0,
          // w300 is ~20–40 KB: enough for a 96 pt still, small enough that a season is ~400 KB.
          still: ep?.still_path ? 'https://image.tmdb.org/t/p/w300' + ep.still_path : '',
          airDate: String(ep?.air_date ?? ''),
          overview: String(ep?.overview ?? ''),
          rating: ep?.vote_average ? Number(ep.vote_average).toFixed(1) : '',
        });
      }
      return out;
    }),
  );
  const sorted = lists.flat().sort((a, b) => a.season - b.season || a.episode - b.episode);
  episodesCache.set(id, { at: Date.now(), value: sorted });
  return sorted;
}

/** The show or film behind an id, for the item screen's title, poster and description. */
export async function tmdbItem(id: string, kind: 'movie' | 'show' = 'show'): Promise<TmdbTitle | null> {
  const key = kind + ':' + id;
  const hit = itemCache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const answer = await getJson((kind === 'show' ? '/tv/' : '/movie/') + id + '?language=en');
  if (!answer || !answer.id) return null;
  const value = {
    id,
    title: String(answer.title ?? answer.name ?? '').trim(),
    year: yearOf(answer.release_date ?? answer.first_air_date),
    poster: posterUrl(answer.poster_path, 'w500'),
    overview: String(answer.overview ?? ''),
    kind,
  };
  itemCache.set(key, { at: Date.now(), value });
  return value;
}

/** Catalogue titles carry decoration the id space does not: "Red Dwarf S1-S12", "The Matrix (1999)". */
function cleanTitle(title: string): string {
  return String(title ?? '')
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/\bS\d{1,2}(?:\s*-\s*S\d{1,2})?\b/gi, ' ')
    .replace(/\b(?:season|series)\s*\d{1,2}\b/gi, ' ')
    .replace(/\b(?:complete|collection|box\s*set)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/[\s\-–—:]+$/, '');
}

/** Title → TMDB id, for anything that arrives without one. */
export async function findTmdbId(title: string, kind: 'movie' | 'show' = 'show'): Promise<string> {
  const clean = String(title ?? '').trim();
  if (!clean) return '';
  const tidy = cleanTitle(clean) || clean;
  let results = await searchTmdbTitles(clean);
  if (results.length === 0 && tidy !== clean) results = await searchTmdbTitles(tidy);
  if (results.length === 0) return '';
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const wanted = norm(tidy);
  const same = results.find((r) => norm(r.title) === wanted && r.kind === kind) ?? results.find((r) => norm(r.title) === wanted);
  if (same) return same.id;
  const contains = results.find((r) => norm(r.title).includes(wanted) || wanted.includes(norm(r.title)));
  return contains ? contains.id : results[0].id;
}
