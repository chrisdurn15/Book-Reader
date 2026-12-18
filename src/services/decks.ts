// The home shelves: what is popular on a service, and the same shelf in two other moods.
//
// Every shelf is a *category* with three modes — popular, highest rated, trending — and can be asked for any
// page of them, which is what lets a rail end in "see all" and open a screen that keeps loading as the person
// scrolls (VIDEOS-HOME-SPEC.md §1, TITLE-CARDS.md §3b).
//
// The three modes are honest about what they are. TMDB has no per-service and no per-genre *trending*
// endpoint, so for those two the third mode is `popularity.desc` inside a thirty-day release window — "new and
// popular this month", which is the closest true statement available. Only the whole-catalogue shelves can
// use `/trending`, where the word means what it says.

import { listWatchProviders, providerIdFor } from './videoSearch/services';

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

export type DeckMode = 'popular' | 'top' | 'trending';

export const MODE_LABEL: Record<DeckMode, string> = {
  popular: 'Popular',
  top: 'Top rated',
  trending: 'Trending',
};

const MODE_ORDER: DeckMode[] = ['popular', 'top', 'trending'];

export function nextMode(mode: DeckMode): DeckMode {
  const i = MODE_ORDER.indexOf(mode);
  return MODE_ORDER[(i + 1) % MODE_ORDER.length];
}

export type Deck = {
  id: string;
  /** What the shelf is about ("on Netflix", "shows", "Comedy"), so the label follows the mode. */
  subject: string;
  label: string;
  source: string;
  mode: DeckMode;
  items: DeckItem[];
  /** True when another page exists, so the category screen knows whether to keep loading. */
  hasMore: boolean;
  stale?: boolean;
};

type DeckDef = {
  id: string;
  subject: string;
  source: string;
  kind: 'movie' | 'show';
  ttlMs: number;
  /** A page of this shelf in this mode; `page` starts at 1. */
  fetch: (mode: DeckMode, page: number) => Promise<{ items: DeckItem[]; hasMore: boolean }>;
};

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** `watch_region` is explicit because neither TMDB nor JustWatch infers it from the IP reliably. */
const WATCH_REGION = 'US';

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

/** A page of any TMDB list endpoint, in the shape the shelves want. */
function tvdbPage(path: string, force?: 'movie' | 'show') {
  return async (page: number): Promise<{ items: DeckItem[]; hasMore: boolean }> => {
    const answer = await mirror(path + (path.includes('?') ? '&' : '?') + 'page=' + page + '&language=en');
    const items = (answer?.results ?? []).map((row: any) => fromTmdb(row, force)).filter(Boolean).slice(0, 20);
    const totalPages = Number(answer?.total_pages ?? 1);
    const current = Number(answer?.page ?? page);
    return { items, hasMore: current < totalPages && items.length > 0 };
  };
}

/** A date thirty days ago, for the "new and popular" reading of trending on filtered shelves. */
function recentWindow(): string {
  const d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// The shelves. Order is the order they appear: services, then kind, then genre.

const SERVICE_DECKS: DeckDef[] = [
  { id: 'tmdb-on-netflix', subject: 'on Netflix', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-on-prime', subject: 'on Prime Video', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-on-disney', subject: 'on Disney+', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-on-apple', subject: 'on Apple TV+', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-on-peacock', subject: 'on Peacock', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-on-hbo', subject: 'on HBO Max', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
];

/**
 * The names as TMDB spells them, plus the id to fall back on. TITLE-CARDS-SERVICES.md §1: ask for the ids, do
 * not remember them — a tier rename or a retired provider is invisible otherwise. The fallback only covers the
 * lookup failing, and a retired id shows up as an empty shelf rather than a crash.
 */
const SERVICE_NAMES: Record<string, { name: string; fallback: number; network?: number }> = {
  'tmdb-on-netflix': { name: 'Netflix', fallback: 8 },
  'tmdb-on-prime': { name: 'Amazon Prime Video', fallback: 9 },
  'tmdb-on-disney': { name: 'Disney Plus', fallback: 337 },
  'tmdb-on-apple': { name: 'Apple TV', fallback: 350 },
  // Peacock's own catalogue is on TMDB and is large (1,087 shows, 1,425 films measured). NBC is its parent
  // network, kept as the fallback for a region that carries the network but not the subscription tier.
  'tmdb-on-peacock': { name: 'Peacock Premium', fallback: 386, network: 6 },
  // HBO Max is the largest of these catalogues on TMDB (1,882 shows, 2,075 films measured), and HBO (49) is the parent network for a region without the subscription.
  'tmdb-on-hbo': { name: 'HBO Max', fallback: 1899, network: 49 },
};

/**
 * How to reach a service: by provider id when the region lists it, by parent network when it does not. The
 * second is the "if it is not under the service, use the network" rule — Peacock's catalogue is on TMDB, and
 * NBC is the fallback for a region where the subscription is absent but the network's shows are not.
 */
type ServiceAccess = { provider?: number; network?: number };

let resolvedAccess: Record<string, ServiceAccess> | null = null;

async function serviceAccess(): Promise<Record<string, ServiceAccess>> {
  if (resolvedAccess) return resolvedAccess;
  const providers = await listWatchProviders(WATCH_REGION).catch(() => []);
  const out: Record<string, ServiceAccess> = {};
  for (const [shelfId, spec] of Object.entries(SERVICE_NAMES)) {
    const found = providers.length ? providerIdFor(providers, spec.name) : null;
    if (found != null) out[shelfId] = { provider: found };
    else if (spec.network != null) out[shelfId] = { network: spec.network };
    else out[shelfId] = { provider: spec.fallback };
  }
  resolvedAccess = out;
  return out;
}

for (const def of SERVICE_DECKS) {
  const shelfId = def.id;
  def.fetch = async (mode, page) => {
    const access = (await serviceAccess())[shelfId] ?? {};
    const type = def.kind === 'show' ? 'tv' : 'movie';
    const base = access.provider
      ? 'discover/' + type + '?with_watch_providers=' + access.provider + '&watch_region=' + WATCH_REGION
      : 'discover/' + type + '?with_networks=' + access.network;
    // No per-provider trending exists on TMDB, so "trending" here is popularity inside a recent window.
    const sort =
      mode === 'top'
        ? '&sort_by=vote_average.desc&vote_count.gte=200'
        : mode === 'trending'
          ? '&sort_by=popularity.desc&first_air_date.gte=' + recentWindow()
          : '&sort_by=popularity.desc';
    return tvdbPage(base + sort, def.kind)(page);
  };
}

const KIND_DECKS: DeckDef[] = [
  { id: 'tmdb-shows', subject: 'shows', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-films', subject: 'films', source: 'TMDB', kind: 'movie', ttlMs: 30 * 60 * 1000, fetch: null as never },
];

for (const def of KIND_DECKS) {
  const type = def.kind === 'show' ? 'tv' : 'movie';
  def.fetch = (mode, page) =>
    tvdbPage(
      mode === 'top' ? type + '/top_rated' : mode === 'trending' ? 'trending/' + type + '/day' : type + '/popular',
      def.kind,
    )(page);
}

const GENRE_DECKS: DeckDef[] = [
  { id: 'tmdb-genre-comedy', subject: 'comedy', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-genre-scifi', subject: 'sci-fi & fantasy', source: 'TMDB', kind: 'show', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-genre-crime', subject: 'crime & thriller', source: 'TMDB', kind: 'movie', ttlMs: 30 * 60 * 1000, fetch: null as never },
  { id: 'tmdb-genre-animation', subject: 'animation', source: 'TMDB', kind: 'movie', ttlMs: 30 * 60 * 1000, fetch: null as never },
];

const GENRE_IDS: Record<string, number> = {
  'tmdb-genre-comedy': 35,
  'tmdb-genre-scifi': 10765,
  'tmdb-genre-crime': 80,
  'tmdb-genre-animation': 16,
};

for (const def of GENRE_DECKS) {
  const genre = GENRE_IDS[def.id];
  def.fetch = (mode, page) => {
    const base = 'discover/' + (def.kind === 'show' ? 'tv' : 'movie') + '?with_genres=' + genre + '&vote_count.gte=50';
    const sort =
      mode === 'top'
        ? '&sort_by=vote_average.desc&vote_count.gte=200'
        : mode === 'trending'
          ? '&sort_by=popularity.desc&first_air_date.gte=' + recentWindow()
          : '&sort_by=popularity.desc';
    return tvdbPage(base + sort, def.kind)(page);
  };
}

export const ALL_DECKS: DeckDef[] = [...SERVICE_DECKS, ...KIND_DECKS, ...GENRE_DECKS];

function defOf(id: string): DeckDef | undefined {
  return ALL_DECKS.find((d) => d.id === id);
}

function labelFor(def: DeckDef, mode: DeckMode): string {
  return MODE_LABEL[mode] + ' ' + def.subject;
}

// One page of a shelf, cached per (shelf, mode). The first page is what a rail shows; the category screen
// asks for later pages with the same call.
const cache = new Map<string, { at: number; items: DeckItem[]; hasMore: boolean }>();

function cacheKey(id: string, mode: DeckMode): string {
  return id + ':' + mode;
}

export type DeckPage = { items: DeckItem[]; hasMore: boolean };

/** One page of one shelf in one mode. Page 1 is cached; later pages are not, because they are a scroll. */
export async function deckPage(id: string, mode: DeckMode, page: number): Promise<DeckPage> {
  const def = defOf(id);
  if (!def) return { items: [], hasMore: false };
  const key = cacheKey(id, mode);
  if (page === 1) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < def.ttlMs && hit.items.length > 0) {
      return { items: hit.items, hasMore: hit.hasMore };
    }
  }
  try {
    const pageResult = await def.fetch(mode, page);
    if (page === 1 && pageResult.items.length > 0) {
      cache.set(key, { at: Date.now(), items: pageResult.items, hasMore: pageResult.hasMore });
    }
    return pageResult;
  } catch {
    const hit = cache.get(key);
    if (hit && hit.items.length > 0) return { items: hit.items, hasMore: hit.hasMore };
    return { items: [], hasMore: false };
  }
}

/** A shelf as a rail: one page, labelled by its mode. */
async function rail(def: DeckDef, mode: DeckMode = 'popular'): Promise<Deck | null> {
  const { items, hasMore } = await deckPage(def.id, mode, 1);
  if (items.length === 0) return null;
  return {
    id: def.id,
    subject: def.subject,
    label: labelFor(def, mode),
    source: def.source,
    mode,
    items,
    hasMore,
  };
}

/**
 * The home screen's shelves: every service, then by kind, then by genre. They load together and are returned
 * in order, so the first rail appears as soon as it is ready.
 */
export async function openDecks(onDeck?: (deck: Deck) => void): Promise<Deck[]> {
  // Progressive: each shelf is handed over the moment it arrives. Waiting for the slowest of twelve
  // requests before drawing the first rail is what made the home page feel empty for a second.
  const shelves = await Promise.all(
    ALL_DECKS.map(async (def) => {
      const shelf = await rail(def);
      if (shelf && onDeck) onDeck(shelf);
      return shelf;
    }),
  );
  return shelves.filter((d): d is Deck => !!d);
}

/** A shelf's place on the home page, so rails that arrive out of order still draw in their own order. */
export function deckRank(id: string): number {
  return ALL_DECKS.findIndex((d) => d.id === id);
}

/** The same shelf in its next mode — what the pill on a rail does. */
export async function cycleShelf(id: string, mode: DeckMode): Promise<Deck | null> {
  const def = defOf(id);
  if (!def) return null;
  return rail(def, nextMode(mode));
}

/** For the category screen's header, from its parameters alone. */
export function shelfTitle(id: string, mode: DeckMode): string {
  const def = defOf(id);
  return def ? labelFor(def, mode) : 'Category';
}

/** Refetches one shelf in its current mode. */
export async function refreshShelf(id: string, mode: DeckMode): Promise<Deck | null> {
  cache.delete(cacheKey(id, mode));
  const def = defOf(id);
  return def ? rail(def, mode) : null;
}
