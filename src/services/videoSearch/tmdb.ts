// Title → TMDB id, so a catalogue item can reach the resolvers that only speak TMDB.
//
// Every frontside in the fmhy list addresses shows by TMDB id and ships a TMDB key in its own JavaScript
// to do it; this uses the same one (watchseries.bar's, which is public in its page). It is a third party's
// key, so it is a stopgap: a key of our own — free to create — is the clean version, and swapping it is one
// constant. What it buys is the id bridge SOURCE-CATALOGUE.md called the one architectural decision left:
// MovieBox carries no TMDB id anywhere, and every resolver that has a reachable CDN needs one.

const TMDB_KEY = '3e20e76d6d210b6cb128d17d233b64dc';
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export type TmdbTitle = { id: string; title: string; year: string; poster: string; kind: 'movie' | 'show' };

async function searchTmdb(kind: 'movie' | 'show', query: string): Promise<TmdbTitle[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const path = kind === 'show' ? 'tv' : 'movie';
    const url =
      'https://api.themoviedb.org/3/search/' +
      path +
      '?query=' +
      encodeURIComponent(query) +
      '&api_key=' +
      TMDB_KEY +
      '&language=en-US&include_adult=false';
    const r = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json', 'User-Agent': UA } });
    if (!r.ok) return [];
    const json = await r.json();
    const out: TmdbTitle[] = [];
    for (const item of json?.results ?? []) {
      const id = String(item?.id ?? '');
      if (!/^\d+$/.test(id)) continue;
      out.push({
        id,
        title: String(item.title ?? item.name ?? ''),
        year: String(item.release_date ?? item.first_air_date ?? '').slice(0, 4),
        poster: item.poster_path ? 'https://image.tmdb.org/t/p/w342' + item.poster_path : '',
        kind,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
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

/** Best match for a title, preferring an exact title and a matching year. */
export async function findTmdbId(title: string, year = '', kind: 'movie' | 'show' = 'show'): Promise<string> {
  const clean = String(title ?? '').trim();
  if (!clean) return '';
  let results = await searchTmdb(kind, clean);
  if (results.length === 0) {
    // The catalogue decorates: try what the decoration was hiding, then the other kind.
    const tidy = cleanTitle(clean);
    if (tidy && tidy !== clean) results = await searchTmdb(kind, tidy);
    if (results.length === 0) results = await searchTmdb(kind === 'show' ? 'movie' : 'show', tidy || clean);
  }
  if (results.length === 0) return '';
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const wanted = norm(cleanTitle(clean) || clean);
  const exact = results.find((r) => norm(r.title) === wanted && (!year || !r.year || r.year === year));
  if (exact) return exact.id;
  const sameTitle = results.find((r) => norm(r.title) === wanted);
  if (sameTitle) return sameTitle.id;
  // "Red Dwarf" vs "Red Dwarf USA": accept a containment match before falling back to the first hit.
  const contains = results.find((r) => wanted.includes(norm(r.title)) || norm(r.title).includes(wanted));
  return contains ? contains.id : results[0].id;
}
