// The home deck: the screen opens onto content instead of onto a menu (VIDEOS-HOME-SPEC.md §1).
//
// A deck is a labelled list of ~20 poster-bearing titles from one source. The pool is randomised per mount
// — never repeating the last three — so the app does not open on the same shelf every time, and the label
// always says which shelf it is (`§1.4`, because a card the person taps should never surprise them about
// where it came from).
//
// Every endpoint here is keyless and verified: the TMDB titles come from the same mirror `tmdb.ts` uses,
// the live list from iptv-org, and the Archive from the query that file already runs.

export type DeckItem = {
  // Prefixed so a tap reuses the existing item path: `tmdb:<id>:<kind>` or a live channel id.
  id: string;
  title: string;
  year: string;
  poster: string;
  overview: string;
  kind?: 'movie' | 'show';
  rating?: string;
};

export type Deck = {
  id: string;
  label: string;
  source: string;
  items: DeckItem[];
  // True when the list was served from cache, so the screen can say "Showing an older list".
  stale?: boolean;
};

type DeckDef = {
  id: string;
  label: string;
  source: string;
  ttlMs: number;
  fetch: () => Promise<DeckItem[]>;
};

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function mirror(path: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const r = await fetch('https://db.wecollege.net/3/' + path, {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': UA },
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function yearOf(value: unknown): string {
  const m = String(value ?? '').match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : '';
}

/** One TMDB row → one card. `force` fills the kind where the endpoint does not state it. */
function fromTmdb(row: any, force?: 'movie' | 'show'): DeckItem | null {
  const id = String(row?.id ?? '');
  if (!/^\d+$/.test(id)) return null;
  const kind = force ?? (row?.media_type === 'movie' ? 'movie' : row?.media_type === 'tv' ? 'show' : undefined);
  const title = String(row?.title ?? row?.name ?? '').trim();
  if (!title) return null;
  return {
    id: 'tmdb:' + id + ':' + (kind ?? 'show'),
    title,
    year: yearOf(row?.release_date ?? row?.first_air_date),
    poster: row?.poster_path ? 'https://image.tmdb.org/t/p/w342' + row.poster_path : '',
    overview: String(row?.overview ?? ''),
    kind,
    rating: row?.vote_average ? Number(row.vote_average).toFixed(1) : '',
  };
}

function tmdbDeck(path: string, force?: 'movie' | 'show'): () => Promise<DeckItem[]> {
  return async () => {
    const answer = await mirror(path);
    return (answer?.results ?? []).map((row: any) => fromTmdb(row, force)).filter(Boolean).slice(0, 20);
  };
}

/** Two endpoints, alternating, so "highest rated" is not all films or all shows. */
async function topRatedMixed(): Promise<DeckItem[]> {
  const [films, shows] = await Promise.all([mirror('movie/top_rated?language=en'), mirror('tv/top_rated?language=en')]);
  const a: DeckItem[] = (films?.results ?? []).map((r: any) => fromTmdb(r, 'movie')).filter(Boolean);
  const b: DeckItem[] = (shows?.results ?? []).map((r: any) => fromTmdb(r, 'show')).filter(Boolean);
  const out: DeckItem[] = [];
  for (let i = 0; i < 10 && (a[i] || b[i]); i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out.slice(0, 20);
}

const POOL: DeckDef[] = [
  { id: 'tmdb-trending-day', label: 'Trending today', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('trending/all/day?language=en') },
  { id: 'tmdb-trending-week', label: 'Trending this week', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('trending/all/week?language=en') },
  { id: 'tmdb-popular-movies', label: 'Popular films', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('movie/popular?language=en', 'movie') },
  { id: 'tmdb-popular-tv', label: 'Popular shows', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('tv/popular?language=en', 'show') },
  { id: 'tmdb-top-rated', label: 'Highest rated', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: topRatedMixed },
  {
    id: 'live-now',
    label: 'On now',
    source: 'Live TV',
    ttlMs: 24 * 60 * 60 * 1000,
    // Channels have no posters; the tile falls back to its initials, which the grid already handles.
    // Imported lazily so the pool needs no device modules until a live deck is actually picked.
    fetch: async () => {
      const { searchLive } = await import('./videoSearch/live');
      const channels = await searchLive('', 20);
      return channels.map((c) => ({ id: c.id, title: c.title, year: '', poster: '', overview: '', rating: c.quality }));
    },
  },
];

const cache = new Map<string, { at: number; items: DeckItem[] }>();

// The last picks, so two consecutive opens never look the same.
let recent: string[] = [];

function choose(exclude: string[] = []): DeckDef {
  const banned = new Set([...exclude, ...recent]);
  let choices = POOL.filter((d) => !banned.has(d.id));
  if (choices.length === 0) choices = POOL.filter((d) => !exclude.includes(d.id));
  if (choices.length === 0) choices = POOL;
  const pick = choices[Math.floor(Math.random() * choices.length)] ?? POOL[0];
  recent = [pick.id, ...recent.filter((id) => id !== pick.id)].slice(0, 3);
  return pick;
}

/** Fetches a deck, reusing a fresh cache entry. Returns null only when the deck has nothing to show. */
async function load(def: DeckDef): Promise<Deck | null> {
  const hit = cache.get(def.id);
  if (hit && Date.now() - hit.at < def.ttlMs && hit.items.length > 0) {
    return { id: def.id, label: def.label, source: def.source, items: hit.items };
  }
  try {
    const items = (await def.fetch()).filter((item) => item.title);
    if (items.length === 0) return null;
    cache.set(def.id, { at: Date.now(), items });
    return { id: def.id, label: def.label, source: def.source, items };
  } catch {
    // A stale deck beats an empty screen.
    if (hit && hit.items.length > 0) {
      return { id: def.id, label: def.label, source: def.source, items: hit.items, stale: true };
    }
    return null;
  }
}

/** The deck to open with: a fresh random pick, with one alternate tried before giving up. */
export async function openDeck(exclude: string[] = []): Promise<Deck | null> {
  const first = choose(exclude);
  const deck = await load(first);
  if (deck) return deck;
  const second = choose([first.id]);
  if (second.id === first.id) return null;
  return load(second);
}

/** Pull-to-refresh: the same shelf, refetched. */
export async function refreshDeck(id: string): Promise<Deck | null> {
  const def = POOL.find((d) => d.id === id);
  if (!def) return null;
  cache.delete(def.id);
  return load(def);
}

export function deckCount(): number {
  return POOL.length;
}
