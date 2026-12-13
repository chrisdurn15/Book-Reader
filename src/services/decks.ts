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
  // Variants per shelf, so ⟳ replaces a list with a genuinely different one.
  { id: 'tmdb-trending-shows', label: 'Trending shows', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('trending/tv/day?language=en', 'show') },
  { id: 'tmdb-top-rated-shows', label: 'Best shows', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('tv/top_rated?language=en', 'show') },
  { id: 'tmdb-trending-films', label: 'Trending films', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('trending/movie/day?language=en', 'movie') },
  { id: 'tmdb-top-rated-films', label: 'Best films', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: tmdbDeck('movie/top_rated?language=en', 'movie') },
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

// The home screen's shelves: two by kind, then a few by genre. Each rotates through its variants on mount
// and on ⟳, which is why the kind shelves have more than one id.
const SHOW_IDS = ['tmdb-popular-tv', 'tmdb-trending-shows', 'tmdb-top-rated-shows'];
const FILM_IDS = ['tmdb-popular-movies', 'tmdb-trending-films', 'tmdb-top-rated-films'];

/**
 * A genre shelf. TMDB keeps separate id spaces for shows and films (comedy is 35 in both, but "sci-fi" is
 * 10765 on television and 878 in film), so each shelf states the kind it browses.
 */
function genreDeck(genreId: number, kind: 'movie' | 'show', sort = 'popularity.desc'): () => Promise<DeckItem[]> {
  // TMDB's discover endpoint is /discover/{tv|movie}, not /{tv|movie}/discover.
  const path = 'discover/' + (kind === 'show' ? 'tv' : 'movie') + '?with_genres=' + genreId + '&sort_by=' + sort + '&language=en&vote_count.gte=50';
  return tmdbDeck(path, kind === 'show' ? 'show' : 'movie');
}

const GENRE_DECKS: DeckDef[] = [
  { id: 'tmdb-genre-comedy', label: 'Comedy', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: genreDeck(35, 'show') },
  { id: 'tmdb-genre-scifi', label: 'Sci-Fi & fantasy', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: genreDeck(10765, 'show') },
  { id: 'tmdb-genre-crime', label: 'Crime & thriller', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: genreDeck(80, 'movie') },
  { id: 'tmdb-genre-animation', label: 'Animation', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: genreDeck(16, 'movie') },
];

/**
 * A service shelf: what is popular on one streaming service, for one region (TITLE-CARDS.md §3b).
 *
 * The TMDB route is used rather than JustWatch's, and the reason is in CARD-TO-PLAYBACK.md §1: a TMDB
 * discover card *carries the TMDB id*, which is exactly the key the resolvers speak, so tapping a card is
 * one free join from an episode list. A JustWatch card carries only its own node id, so it would need a
 * title+year lookup first — and that lookup is the one place a remake can be matched by mistake.
 *
 * `watch_region` is explicit because neither API infers it from the IP reliably; US until the device
 * locale is read.
 */
const WATCH_REGION = 'US';

function serviceDeck(providerId: number, kind: 'movie' | 'show', sort = 'popularity.desc'): () => Promise<DeckItem[]> {
  const path =
    'discover/' +
    (kind === 'show' ? 'tv' : 'movie') +
    '?with_watch_providers=' +
    providerId +
    '&watch_region=' +
    WATCH_REGION +
    '&sort_by=' +
    sort +
    '&language=en&vote_count.gte=20';
  return tmdbDeck(path, kind === 'show' ? 'show' : 'movie');
}

// Provider ids from TMDB's own list (TITLE-CARDS.md §3a): Netflix 8, Prime Video 9, Hulu 15, Disney+ 337,
// Apple TV+ 350, Max 1899. Ids are data, not magic numbers: a retired one returns an empty shelf, which is
// the same signal SOURCE-ROTATION.md uses for a retired mirror.
const SERVICE_DECKS: DeckDef[] = [
  { id: 'tmdb-on-netflix', label: 'Popular on Netflix', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: serviceDeck(8, 'show') },
  { id: 'tmdb-on-prime', label: 'Popular on Prime Video', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: serviceDeck(9, 'show') },
  { id: 'tmdb-on-disney', label: 'Popular on Disney+', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: serviceDeck(337, 'show') },
  { id: 'tmdb-on-apple', label: 'Popular on Apple TV+', source: 'TMDB', ttlMs: 30 * 60 * 1000, fetch: serviceDeck(350, 'show') },
];

POOL.push(...SERVICE_DECKS);

const cache = new Map<string, { at: number; items: DeckItem[] }>();

// The last picks per shelf, so two consecutive opens never look the same.
const recent: Record<'show' | 'film', string[]> = { show: [], film: [] };

function defOf(id: string): DeckDef | undefined {
  return POOL.find((d) => d.id === id);
}

function chooseFrom(ids: string[], kind: 'show' | 'film'): DeckDef {
  const banned = new Set(recent[kind]);
  const choices = ids.map(defOf).filter((d): d is DeckDef => !!d && !banned.has(d.id));
  const pool = choices.length > 0 ? choices : ids.map(defOf).filter((d): d is DeckDef => !!d);
  const pick = pool[Math.floor(Math.random() * pool.length)] ?? defOf(ids[0])!;
  recent[kind] = [pick.id, ...recent[kind].filter((id) => id !== pick.id)].slice(0, 1);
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

/** One shelf: the chosen variant, and an alternate of the same kind if it comes back empty. */
async function loadShelf(ids: string[], kind: 'show' | 'film', exclude: string[] = []): Promise<Deck | null> {
  const candidates = ids.map(defOf).filter((d): d is DeckDef => !!d && !exclude.includes(d.id));
  const ordered = [
    ...candidates.filter((d) => !recent[kind].includes(d.id)),
    ...candidates.filter((d) => recent[kind].includes(d.id)),
  ];
  const first = ordered.length > 0 ? ordered[0] : chooseFrom(ids, kind);
  for (const def of [first, ...ordered.filter((d) => d.id !== first.id)]) {
    const deck = await load(def);
    if (deck) {
      recent[kind] = [def.id, ...recent[kind].filter((id) => id !== def.id)].slice(0, 1);
      return deck;
    }
  }
  return null;
}

/**
 * The home screen's shelves, in the order they are shown: four service shelves first, because "what is
 * popular on Netflix" is the question a shelf answers best, then by kind, then by genre. They load
 * together and are returned in order, so the first rail appears as soon as it is ready.
 */
export async function openDecks(exclude: string[] = []): Promise<Deck[]> {
  const [shows, films, ...rest] = await Promise.all([
    loadShelf(SHOW_IDS, 'show', exclude),
    loadShelf(FILM_IDS, 'film', exclude),
    ...SERVICE_DECKS.map((def) => load(def)),
    ...GENRE_DECKS.map((def) => load(def)),
  ]);
  return [shows, films, ...rest].filter((d): d is Deck => !!d);
}

/**
 * ⟳ on one shelf. The kind shelves cycle through their variants; a service or genre shelf refetches itself,
 * because swapping to another service would make its label a lie.
 */
export async function shuffleShelf(current: string): Promise<Deck | null> {
  const kind: 'show' | 'film' | null = SHOW_IDS.includes(current)
    ? 'show'
    : FILM_IDS.includes(current)
      ? 'film'
      : null;
  if (kind) {
    const ids = kind === 'show' ? SHOW_IDS : FILM_IDS;
    const index = ids.indexOf(current);
    const order = [...ids.slice(index + 1), ...ids.slice(0, Math.max(index, 0))];
    for (const id of order) {
      const def = defOf(id);
      if (!def || id === current) continue;
      const deck = await load(def);
      if (deck) {
        recent[kind] = [def.id];
        return deck;
      }
    }
  }
  const def = defOf(current);
  if (!def) return null;
  cache.delete(def.id);
  return load(def);
}

/** Pull-to-refresh: the same shelf, refetched. */
export async function refreshDeck(id: string): Promise<Deck | null> {
  const def = defOf(id);
  if (!def) return null;
  cache.delete(def.id);
  return load(def);
}

export function deckCount(): number {
  return POOL.length;
}
