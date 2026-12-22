// Movies and TV from the Internet Archive: search, episode lists, streaming URLs and downloads.
import * as FileSystem from 'expo-file-system/legacy';
import { getRandomUserAgent } from '../constants/network';
import { titleMatches } from './videoSearch/streamTarget';
import { searchTmdbTitles, tmdbEpisodes, tmdbItem, type TmdbEpisode, type TmdbTitle } from './videoSearch/tmdb';
import { findLiveChannel, liveItem, searchLive } from './videoSearch/live';
import { loadCommonsItem, searchCommons } from './videoSearch/commonswiki';

export type VideoKind = 'movies' | 'tv';

// Where a search looks. The streaming sites are gone with the frontside layer: what is left is the
// catalogue (TMDB), live channels, and the Archive and Commons.
export type VideoSource = 'archive' | 'commons' | 'live' | 'tmdb';
export type SearchMode = 'title' | 'text';
// What the person is looking for, chosen before a search. 'any' takes whatever the source has; the
// others make a source with no episodes (or only episodes) fail the completeness test, so a film page
// cannot answer a search for a show.
export type Want = 'any' | 'movie' | 'show';

export type VideoResult = {
  id: string;
  title: string;
  year: string;
  runtime: string;
  publicDomain: boolean;
  thumb: string;
  // What this is, so one search can list films and shows together and still label each row. Unset
  // when nothing knows: the archive says so through its collection, a catalogue row through its subject type.
  kind?: 'movie' | 'show';
  // Which site listed it, so results can be grouped by source: the same title can come from several and
  // they do not play equally well.
  source?: string;
};

export type Episode = {
  key: string; // itemId/fileName, unique across the app
  itemId: string;
  file: string; // path inside the item
  title: string;
  season: number | null;
  episode: number | null;
  url: string;
  size: number | null;
  seconds: number | null;
  // `url` is a player page rather than a media file: the stream has to be read out of it before the
  // app's own player can open it. The catalogue and TMDB rows produce these.
  needsStream?: boolean;
  // Per-episode artwork and date, when the catalogue knows them: an episode row is a card, not a line.
  still?: string;
  airDate?: string;
  overview?: string;
  // Sent with the download, for the CDNs that only serve a file with the right referer.
  headers?: Record<string, string>;
};

export type VideoItem = {
  id: string;
  title: string;
  year: string;
  description: string;
  publicDomain: boolean;
  episodes: Episode[];
  // The poster the listing showed, so the item screen can carry the same picture.
  thumb?: string;
  // Catalogue metadata reused for an Archive item when a confident TMDB match exists. The playable
  // rows stay the Archive's own files; these only supply the show's counts and title cards.
  seasonCount?: number;
  episodeCount?: number;
};

export type SavedVideo = {
  key: string;
  itemId: string;
  itemTitle: string;
  title: string;
  season: number | null;
  episode: number | null;
  file: string; // file name inside videoDir
  size: number | null;
  added: number;
};

// `moviesandfilms` is the Archive's own catch-all films collection (114,700 items measured) and
// `television` the television one (843,037): the curated lists below are precise but narrow, and these
// widen what a title match can find without giving up the "films" restriction.
const MOVIE_COLLECTIONS = [
  'feature_films',
  'moviesandfilms',
  'silent_films',
  'Film_Noir',
  'SciFi_Horror',
  'Comedy_Films',
  'classic_cartoons',
  'animationandcartoons',
  'prelinger',
];
const TV_COLLECTIONS = ['classic_tv', 'television'];
// The Archive's community uploads: `opensource_movies` is the "Community Video" collection, and
// `community` is its parent uploads collection. They are where ordinary titles and old television
// actually live (measured: 2.7 M and 4.9 M items), so they are searched alongside the curated film and
// television collections, with the broad `mediatype:movies` query still backing them up.
const COMMUNITY_COLLECTIONS = ['opensource_movies', 'community'];

const PAGE_SIZE = 30;

function first(v: unknown): string {
  if (Array.isArray(v)) return v.length ? String(v[0]) : '';
  return v == null ? '' : String(v);
}

/** The Archive's own picture for an item: its uploaded poster if it has one, otherwise a frame. */
export function archiveThumb(identifier: string): string {
  return 'https://archive.org/services/img/' + encodeURIComponent(identifier);
}

function isPublicDomain(license: unknown): boolean {
  return /publicdomain|creativecommons/i.test(first(license));
}

async function getJson(url: string, ms = 20000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json', 'User-Agent': getRandomUserAgent() } });
    const body = await r.text();
    if (!r.ok) throw new Error('Internet Archive returned HTTP ' + r.status + '.');
    try {
      return JSON.parse(body);
    } catch {
      throw new Error('Internet Archive sent a reply that is not JSON: ' + body.slice(0, 120).replace(/\s+/g, ' '));
    }
  } finally {
    clearTimeout(t);
  }
}

function cleanQuery(q: string): string {
  // Remove the characters that have a meaning in Internet Archive's search syntax. A plain character
  // list on purpose: Unicode classes such as \p{L} are not handled the same by every JS engine.
  return q.replace(/[+\-&|!(){}[\]^"~*?:\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// `info` says what was asked and what came back, so an empty result can be explained on screen.
// `source` selects the backend: 'archive' hits the Internet Archive's movie collections; 'commons'
// hits Wikimedia Commons, whose files are a flat, actively-updated list rather than a curated genre.
export async function searchVideos(
  query: string,
  kind: VideoKind,
  page = 1,
  // Which query later pages continue: the title search, or the all-text search it fell back to.
  mode: SearchMode = 'title',
  source: VideoSource = 'archive',
  // For sources that answer a site at a time: results so far, so the list can fill in as it goes.
  onPartial?: (results: VideoResult[]) => void,
  // Shows, films, or whatever the sources have.
  want: Want = 'any'
): Promise<{ results: VideoResult[]; total: number; info: string; mode: SearchMode }> {
  if (source === 'live') {
    // Live is browsed, not looked up: an empty box lists channels, and a query filters the same list.
    const channels = await searchLive(query, 80);
    const results = channels.map((channel) => ({
      id: channel.id,
      title: channel.title,
      year: '',
      runtime: channel.quality ? channel.quality : 'LIVE',
      publicDomain: false,
      thumb: '',
      source: 'Live TV',
    }));
    onPartial?.(results.slice());
    return {
      total: results.length,
      results,
      info: query.trim() ? 'Channels matching "' + query.trim() + '".' : 'Live channels.',
      mode: 'title',
    };
  }
  if (source === 'tmdb') {
    // One keyless TMDB search: every hit carries a poster, a description, a year and the id the
    // resolvers speak, so no site has to be searched and no browser is involved.
    const hits = await searchTmdbTitles(query);
    const wanted = hits.filter((h) => (want === 'show' ? h.kind === 'show' : want === 'movie' ? h.kind === 'movie' : true));
    const results = wanted
      .filter((h) => titleMatches(h.title, query))
      .map((h) => ({
        id: 'tmdb:' + h.id + ':' + h.kind,
        title: h.title,
        year: h.year,
        runtime: '',
        publicDomain: false,
        thumb: h.poster,
        kind: h.kind,
        source: 'TMDB',
      }));
    onPartial?.(results.slice());
    return {
      total: results.length,
      results,
      info: 'Searched "' + query.trim() + '" in TMDB: ' + results.length + ' of ' + hits.length + ' hit(s) match.',
      mode: 'title',
    };
  }
  if (source === 'commons') {
    const r = await searchCommons(query, page);
    return {
      total: r.total,
      results: r.results,
      info: 'Searched "' + query.trim() + '" on Wikimedia Commons.',
      mode: 'title',
    };
  }
  const asked: string[] = [];
  const terms = cleanQuery(query);
  // One search for films and shows together: the archive says which each item is through its
  // collection, so `kind` no longer narrows the query. It stays in the signature because the screen
  // still has to tell the player what it opened.
  const cols = [...MOVIE_COLLECTIONS, ...TV_COLLECTIONS, ...COMMUNITY_COLLECTIONS].join(' OR ');
  const tvCols = new Set(TV_COLLECTIONS.map((c) => c.toLowerCase()));
  // The curated collections and the community uploads are searched together: the community is where
  // ordinary films, shows and old television actually live, and `mediatype:movies` remains the backing
  // set that catches everything else. One query per tier, in order, so a tier that fails to answer
  // cannot take the whole search down with it.
  const curated = `mediatype:movies AND collection:(${cols}) AND -access-restricted-item:true`;
  const broad = 'mediatype:movies AND -access-restricted-item:true';
  const run = async (q: string) => {
    const params = [
      'q=' + encodeURIComponent(q),
      ...['identifier', 'title', 'year', 'runtime', 'licenseurl', 'collection', 'description'].map((f) => 'fl%5B%5D=' + f),
      'sort%5B%5D=' + encodeURIComponent('downloads desc'),
      'rows=' + PAGE_SIZE,
      'page=' + page,
      'output=json',
    ].join('&');
    const url = 'https://archive.org/advancedsearch.php?' + params;
    console.log('[videos] search', url);
    const json = await getJson(url);
    if (json && json.error) throw new Error('Internet Archive: ' + String(json.error).slice(0, 200));
    if (!json || !json.response) throw new Error('Internet Archive sent an unexpected reply.');
    const docs: any[] = (json && json.response && json.response.docs) || [];
    const total = Number((json && json.response && json.response.numFound) || 0);
    asked.push(q.split(' AND ')[0] + ' → ' + total);
    console.log('[videos] found', total, 'for', q);
    return {
      total,
      results: docs
        .filter((d) => d && d.identifier && d.title)
        .map((d) => ({
          id: String(d.identifier),
          title: first(d.title),
          year: first(d.year).slice(0, 4),
          runtime: first(d.runtime),
          publicDomain: isPublicDomain(d.licenseurl),
          // The Archive's own image service: an item's first frame or its uploaded poster.
          thumb: archiveThumb(String(d.identifier)),
          kind: (Array.isArray(d.collection) ? d.collection : [d.collection])
            .map((c: unknown) => String(c).toLowerCase())
            .some((c: string) => tvCols.has(c))
            ? ('show' as const)
            : undefined,
        })),
    };
  };
  const info = () => 'Searched for "' + terms + '" (typed: "' + query.trim() + '"): ' + asked.join(', ');
  // A tier that fails must not blank the whole section: the next tier is tried instead, and the first
  // error is only raised when every tier failed. That is the difference between "nothing matched" and
  // "the Archive did not answer".
  let answered = false;
  let firstError: unknown = null;
  const tryRun = async (q: string) => {
    try {
      const r = await run(q);
      answered = true;
      return r;
    } catch (e) {
      if (firstError == null) firstError = e;
      console.log('[videos] archive tier failed', e);
      return { total: 0, results: [] as VideoResult[] };
    }
  };
  if (!terms) {
    const r = await tryRun(broad);
    if (!answered) throw firstError ?? new Error('The Internet Archive did not answer.');
    return { ...r, info: info(), mode: 'title' };
  }
  if (page > 1) {
    const r = await tryRun(mode === 'text' ? `(${terms}) AND ${broad}` : `title:(${terms}) AND ${broad}`);
    if (!answered) throw firstError ?? new Error('The Internet Archive did not answer.');
    return { ...r, info: info(), mode };
  }
  const merge = (lists: VideoResult[][]): VideoResult[] => {
    const seen = new Set<string>();
    const out: VideoResult[] = [];
    for (const list of lists) {
      for (const r of list) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        out.push(r);
      }
    }
    return out;
  };
  // Curated/community title matches are the most precise; then title matches anywhere; then all text
  // anywhere. One tier at a time: running the curated and community queries in parallel doubled the
  // Archive's load and let a single refusal blank the section.
  const byCurated = await tryRun(`title:(${terms}) AND ${curated}`);
  if (byCurated.total >= 5) return { ...byCurated, info: info(), mode: 'title' };
  const byTitle = await tryRun(`title:(${terms}) AND ${broad}`);
  if (byTitle.total >= 5) {
    const results = merge([byCurated.results, byTitle.results]);
    return { total: Math.max(results.length, byTitle.total), results, info: info(), mode: 'title' };
  }
  const byText = await tryRun(`(${terms}) AND ${broad}`);
  if (!answered) throw firstError ?? new Error('The Internet Archive did not answer.');
  const results = merge([byCurated.results, byTitle.results, byText.results]);
  return {
    // The all-text matches include the others, so its count is the real total.
    total: Math.max(results.length, byText.total),
    results,
    info: info(),
    mode: 'text',
  };
}

// Formats a phone can play, best first.
const PLAYABLE = ['h.264', 'h.264 IA', 'MPEG4', '512Kb MPEG4'];

function parseLength(v: unknown): number | null {
  const s = first(v);
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => isNaN(n))) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function episodeNumbers(path: string): { season: number | null; episode: number | null } {
  const name = path.split('/').pop() || path;
  let m =
    name.match(/s(\d{1,2})[\s._-]*e(\d{1,3})/i) ||
    name.match(/\b(\d{1,2})x(\d{1,3})\b/) ||
    // "09E01 Back to Earth" — the community uploads' other common naming.
    name.match(/^(\d{1,2})[\s._-]*e(\d{1,3})\b/i);
  if (m) return { season: Number(m[1]), episode: Number(m[2]) };
  m = path.match(/season[\s._-]*(\d{1,2})/i);
  const ep = name.match(/(?:episode|ep)[\s._-]*(\d{1,3})/i);
  return { season: m ? Number(m[1]) : null, episode: ep ? Number(ep[1]) : null };
}

function episodeTitle(path: string, fileTitle: unknown): string {
  const t = first(fileTitle).trim();
  if (t) return t;
  let name = (path.split('/').pop() || path).replace(/\.[a-z0-9]{2,4}$/i, '').replace(/_512kb$/i, '');
  // "Show S01E02 - Title" -> "Title"; keep the whole name when nothing follows the number.
  const numbered = /s\d{1,2}[\s._-]*e\d{1,3}/i.test(name);
  const rest = name.replace(/^.*?s\d{1,2}[\s._-]*e\d{1,3}[\s._]*(-\s*)?/i, '');
  // Only a show name and a number: the "S1 E2" label says it all.
  if (numbered && !rest.replace(/[\W_]+/g, '')) return '';
  if (rest.trim()) name = rest;
  return name.replace(/[_.]+/g, ' ').replace(/\s+/g, ' ').trim() || path;
}

export function streamUrl(itemId: string, file: string): string {
  return 'https://archive.org/download/' + encodeURIComponent(itemId) + '/' + file.split('/').map(encodeURIComponent).join('/');
}

// ---------- TMDB metadata for Archive items ----------
// The Archive has no TMDB ids. A confident title match lets an Archive item borrow the catalogue's show
// data — its title card, season count, episode count and per-episode cards — while the playable rows stay
// the Archive's own files. Nothing here changes which URLs play or which search directory returns which
// results: TMDB search remains TMDB-only, and Archive search remains Archive-only.

function normaliseTitle(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Titles far too common in the Archive to identify anything on their own. */
const GENERIC_TITLES = new Set([
  'movie',
  'film',
  'video',
  'test',
  'untitled',
  'clip',
  'trailer',
  'sample',
  'home video',
  'home movie',
  'full movie',
  'feature film',
  'short film',
  'documentary',
  'the end',
  'the beginning',
  'part 1',
  'part 2',
  'episode 1',
  'pilot',
]);

/** What to ask TMDB for when the Archive title is decorated ("Complete TV Series threesixtyp"). */
function archiveTitleCandidates(title: string, episodes: Episode[]): string[] {
  const out: string[] = [];
  const add = (value: string) => {
    const clean = value.replace(/\s+/g, ' ').trim();
    if (clean.length >= 2 && !out.includes(clean)) out.push(clean);
  };
  const strip = (value: string) =>
    value
      .replace(/\s*[\[(][^\])]*[\])]\s*/g, ' ')
      .replace(/\b(?:complete|full|entire)\s+(?:tv\s+|television\s+)?series\b/gi, ' ')
      .replace(/\b(?:complete|full|entire|collection|box\s*set|dvd\s*rip|dvdrip|bluray|blu-ray|remastered)\b/gi, ' ')
      .replace(/\b(?:1080p|720p|480p|x264|h\.?264|hevc)\b/gi, ' ')
      .replace(/\b(?:season|series)\s*\d{1,2}(?:\s*[-–]\s*\d{1,2})?\b/gi, ' ')
      .replace(/\bs\d{1,2}\s*[-–]?\s*s?\d{1,2}\b/gi, ' ')
      .replace(/\b(?:s\d{1,2}[\s._-]*e\d{1,3}|\d{1,2}x\d{1,3})\b.*$/i, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const raw = title.replace(/\s+/g, ' ').trim();
  add(raw);
  add(strip(raw));
  // "Title - Complete ..." / "Title | Season 1": the prefix is the real title in a decorated upload.
  if (/\b(?:complete|full|entire|season|series|collection|box\s*set|episode|ep)\b/i.test(raw)) {
    for (const part of raw.split(/\s+[-–—|]\s+/)) {
      if (part.length < raw.length) add(strip(part));
    }
  }
  // A show's file names often lead with the show title before SxxEyy or an episode number.
  for (const ep of episodes.slice(0, 3)) {
    const base = (ep.file.split('/').pop() || ep.file).replace(/\.[a-z0-9]{2,4}$/i, '');
    const lead = base.split(/\b(?:s\d{1,2}[\s._-]*e\d{1,3}|\d{1,2}x\d{1,3}|episode|ep)\b/i)[0];
    const cleaned = lead
      .replace(/[_.]+/g, ' ')
      .replace(/[\s-]+\d{1,3}[\s-]*$/, ' ')
      .trim();
    if (cleaned.length >= 3) add(cleaned);
  }
  return out.filter((c) => c.length <= 120).slice(0, 5);
}

function archiveTitleScore(
  candidate: string,
  hit: { title: string; kind: 'movie' | 'show'; year: string },
  preferredKind: 'movie' | 'show' | undefined,
  archiveYear: string,
): number {
  const a = normaliseTitle(candidate);
  const b = normaliseTitle(hit.title);
  if (!a || !b || GENERIC_TITLES.has(a) || GENERIC_TITLES.has(b)) return 0;
  let score = 0;
  if (a === b) score = 100;
  else if (a.length >= 4 && b.length >= 4) {
    const aPhrase = ' ' + a + ' ';
    const bPhrase = ' ' + b + ' ';
    if (aPhrase.includes(bPhrase)) score = 80;
    else if (bPhrase.includes(aPhrase)) score = 65;
  }
  if (score === 0) return 0;
  if (preferredKind && hit.kind === preferredKind) score += 15;
  const wantYear = Number(String(archiveYear ?? '').slice(0, 4));
  const gotYear = Number(String(hit.year ?? '').slice(0, 4));
  if (wantYear > 1800 && gotYear > 1800) {
    const delta = Math.abs(wantYear - gotYear);
    if (delta === 0) score += 8;
    else if (delta <= 2) score += 4;
  }
  return score;
}

async function findArchiveTmdbMatch(
  title: string,
  episodes: Episode[],
  year: string,
  preferredKind: 'movie' | 'show' | undefined,
): Promise<TmdbTitle | null> {
  let best: { hit: TmdbTitle; score: number } | null = null;
  for (const candidate of archiveTitleCandidates(title, episodes)) {
    const hits = await searchTmdbTitles(candidate).catch(() => []);
    for (const hit of hits) {
      const score = archiveTitleScore(candidate, hit, preferredKind, year);
      if (score < 60) continue;
      if (!best || score > best.score) best = { hit, score };
    }
    // An exact title match is as good as this is going to get; stop spending searches on decorations.
    if (best && best.score >= 100) break;
  }
  return best ? best.hit : null;
}

function episodeTitleKey(value: string): string {
  return normaliseTitle(
    String(value ?? '')
      .replace(/^\s*\d{1,3}\s*[-–—.)]?\s*/, '')
      .replace(/\b(?:episode|ep)\s*\d{1,3}\b.*$/i, ' '),
  );
}

/**
 * Borrow TMDB's episode cards for the Archive's own files.
 *
 * The Archive rows keep their keys, URLs and download sizes. Only the card — season/episode number,
 * title, still, air date, overview and runtime when the Archive did not have one — is filled from TMDB.
 * Matching is by number first, then by episode title, then by order inside a season whose count lines
 * up exactly; an unmatched row is left untouched rather than mislabelled.
 */
function enrichArchiveEpisodesFromTmdb(episodes: Episode[], tmdb: TmdbEpisode[]): Episode[] {
  if (episodes.length === 0 || tmdb.length === 0) return episodes;
  const byNumber = new Map<string, TmdbEpisode>();
  const byTitle = new Map<string, TmdbEpisode[]>();
  for (const t of tmdb) {
    byNumber.set(t.season + ':' + t.episode, t);
    const key = episodeTitleKey(t.name);
    if (!key) continue;
    const list = byTitle.get(key) || [];
    list.push(t);
    byTitle.set(key, list);
  }
  const bySeason = new Map<number, TmdbEpisode[]>();
  for (const t of tmdb) {
    const list = bySeason.get(t.season) || [];
    list.push(t);
    bySeason.set(t.season, list);
  }
  const archiveBySeason = new Map<number | null, Episode[]>();
  for (const ep of episodes) {
    const list = archiveBySeason.get(ep.season) || [];
    list.push(ep);
    archiveBySeason.set(ep.season, list);
  }
  const orderInSeason = new Map<string, number>();
  for (const [season, list] of archiveBySeason) {
    list.forEach((ep, i) => orderInSeason.set(String(season) + ':' + ep.key, i));
  }
  const firstSeason = bySeason.get(1);

  const filled = episodes.map((ep) => {
    const numbered = ep.season != null && ep.episode != null;
    let t = numbered ? byNumber.get(ep.season + ':' + ep.episode) : undefined;
    if (!t) {
      const key = episodeTitleKey(ep.title);
      const options = key ? byTitle.get(key) || [] : [];
      if (options.length === 1) t = options[0];
      else if (options.length > 1 && ep.season != null) t = options.find((x) => x.season === ep.season);
    }
    if (!t && ep.season != null) {
      const season = bySeason.get(ep.season);
      const mine = archiveBySeason.get(ep.season) || [];
      if (season && season.length === mine.length) {
        const i = orderInSeason.get(ep.season + ':' + ep.key) ?? -1;
        if (i >= 0 && i < season.length) t = season[i];
      }
    }
    if (!t && ep.season == null && firstSeason && firstSeason.length === episodes.length) {
      const i = orderInSeason.get('null:' + ep.key) ?? -1;
      if (i >= 0 && i < firstSeason.length) t = firstSeason[i];
    }
    if (!t) return ep;
    return {
      ...ep,
      // Numbers the Archive could not parse are supplied by the card, so the season list groups properly.
      season: ep.season ?? t.season,
      episode: ep.episode ?? t.episode,
      title: t.name || ep.title,
      still: t.still || ep.still,
      airDate: t.airDate || ep.airDate,
      overview: t.overview || ep.overview,
      seconds: ep.seconds ?? (t.runtime ? t.runtime * 60 : null),
    };
  });

  return filled.sort(
    (a, b) =>
      (a.season ?? 0) - (b.season ?? 0) ||
      (a.episode ?? 0) - (b.episode ?? 0) ||
      a.file.localeCompare(b.file, undefined, { numeric: true }),
  );
}

export async function loadVideoItem(id: string, source: VideoSource = 'archive'): Promise<VideoItem> {
  // A TMDB title: the id is the join key the resolvers speak, and the season/episode list comes from
  // TMDB itself, so the show screen is complete with no scraping and no second source.
  if (id.startsWith('tmdb:')) {
    const [, tmdbId, kind] = id.split(':');
    const type = kind === 'movie' ? 'movie' : 'show';
    const info = await tmdbItem(tmdbId, type);
    const episodes: Episode[] = [];
    if (type === 'show') {
      const list = await tmdbEpisodes(tmdbId);
      for (const ep of list) {
        // The resolver reads the id and the episode straight out of this page URL, which is the shape
        // every provider already speaks.
        episodes.push({
          key: 'tmdb:' + tmdbId + ':' + ep.season + ':' + ep.episode,
          itemId: id,
          file: 'S' + ep.season + ' E' + ep.episode,
          title: ep.name || 'Episode ' + ep.episode,
          season: ep.season,
          episode: ep.episode,
          url: 'https://vidlink.pro/tv/' + tmdbId + '/' + ep.season + '/' + ep.episode,
          size: null,
          seconds: ep.runtime ? ep.runtime * 60 : null,
          needsStream: true,
          still: ep.still,
          airDate: ep.airDate,
          overview: ep.overview,
        });
      }
    } else {
      episodes.push({
        key: 'tmdb:' + tmdbId + ':movie',
        itemId: id,
        file: 'film',
        title: info?.title || 'Film',
        season: null,
        episode: null,
        url: 'https://vidlink.pro/movie/' + tmdbId,
        size: null,
        seconds: null,
        needsStream: true,
        still: info?.poster || '',
        airDate: info?.year || '',
        overview: info?.overview || '',
      });
    }
    if (episodes.length === 0) throw new Error('TMDB has no episodes for this title.');
    return {
      id,
      title: info?.title || id,
      year: info?.year || '',
      description: info?.overview || '',
      publicDomain: false,
      thumb: info?.poster || '',
      episodes,
    };
  }
  // Live: the item is the channel, and its one row is the HLS master itself.
  if (id.startsWith('live:')) {
    const channel = findLiveChannel(id);
    if (!channel) throw new Error('That channel is no longer listed.');
    return liveItem(channel);
  }
  if (source === 'commons') return loadCommonsItem(id);
  const meta = await getJson('https://archive.org/metadata/' + encodeURIComponent(id));
  const md = (meta && meta.metadata) || {};
  if (String(md['access-restricted-item']) === 'true') throw new Error('This video can only be borrowed on archive.org.');
  const files: any[] = (meta && meta.files) || [];

  // One entry per original video: derivatives point back to their original with `original`.
  const groups = new Map<string, any[]>();
  for (const f of files) {
    const fmt = String(f.format || '');
    if (!PLAYABLE.includes(fmt) || !/\.(mp4|m4v)$/i.test(String(f.name || ''))) continue;
    const root = f.source === 'derivative' && f.original ? String(f.original) : String(f.name);
    const list = groups.get(root) || [];
    list.push(f);
    groups.set(root, list);
  }

  const episodes: Episode[] = [];
  for (const [root, list] of groups) {
    list.sort((a, b) => PLAYABLE.indexOf(a.format) - PLAYABLE.indexOf(b.format));
    const f = list[0];
    const seconds = parseLength(f.length) ?? parseLength(list.find((x) => x.length)?.length);
    // Skip samples and trailers that ride along with a film.
    if (seconds != null && seconds < 45) continue;
    const name = String(f.name);
    const nums = episodeNumbers(root);
    episodes.push({
      key: id + '/' + name,
      itemId: id,
      file: name,
      title: episodeTitle(root, f.title || list.find((x) => x.title)?.title),
      season: nums.season,
      episode: nums.episode,
      url: streamUrl(id, name),
      size: f.size ? Number(f.size) : null,
      seconds,
    });
  }

  episodes.sort(
    (a, b) =>
      (a.season ?? 0) - (b.season ?? 0) ||
      (a.episode ?? 0) - (b.episode ?? 0) ||
      a.file.localeCompare(b.file, undefined, { numeric: true })
  );

  const archiveItem: VideoItem = {
    id,
    title: first(md.title) || id,
    year: first(md.year || md.date).slice(0, 4),
    description: first(md.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500),
    publicDomain: isPublicDomain(md.licenseurl),
    // The item's own picture, so the episode rows carry a still instead of a blank tile.
    thumb: archiveThumb(id),
    episodes,
  };

  // Many community uploads carry no TMDB id, because they are not catalogue pages. Match by title and
  // borrow only the catalogue's show metadata: the poster/title card, the season and episode counts, and
  // the per-episode cards. The rows above keep their Archive URLs, so playback and downloads do not change;
  // TMDB search and Archive search stay separate directories.
  const collections = (Array.isArray(md.collection) ? md.collection : [md.collection]).map((c: unknown) =>
    String(c).toLowerCase(),
  );
  const looksLikeShow =
    collections.some((c: string) => TV_COLLECTIONS.some((t) => t.toLowerCase() === c)) ||
    episodes.some((ep) => ep.season != null || ep.episode != null);
  const preferredKind: 'movie' | 'show' | undefined = looksLikeShow
    ? 'show'
    : episodes.length === 1
      ? 'movie'
      : undefined;
  try {
    const match = await findArchiveTmdbMatch(archiveItem.title, episodes, archiveItem.year, preferredKind);
    if (match) {
      let tmdbList: TmdbEpisode[] = [];
      if (match.kind === 'show') {
        try {
          tmdbList = await tmdbEpisodes(match.id);
        } catch (e) {
          console.log('[videos] TMDB episodes unavailable for ' + id + ': ' + (e instanceof Error ? e.message : String(e)));
        }
      }
      const cards = match.kind === 'show' ? enrichArchiveEpisodesFromTmdb(episodes, tmdbList) : episodes;
      const seasons = new Set(tmdbList.map((e) => e.season));
      console.log('[videos] archive item ' + id + ' using TMDB metadata ' + match.kind + ' ' + match.id);
      return {
        ...archiveItem,
        // The catalogue's poster is the title card; the Archive image service is often just a frame.
        thumb: match.poster || archiveItem.thumb,
        year: archiveItem.year || match.year,
        description: archiveItem.description || match.overview,
        episodes: cards,
        seasonCount: match.kind === 'show' && seasons.size > 0 ? seasons.size : archiveItem.seasonCount,
        episodeCount: match.kind === 'show' && tmdbList.length > 0 ? tmdbList.length : archiveItem.episodeCount,
      };
    }
  } catch (e) {
    console.log('[videos] TMDB metadata unavailable for ' + id + ': ' + (e instanceof Error ? e.message : String(e)));
  }
  return archiveItem;
}

export function formatSize(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + ' GB';
  return Math.max(1, Math.round(bytes / 1e6)) + ' MB';
}

// Archive and Commons links point at a media file. Frontside links are player/embed pages with no
// media extension, and downloading one yields an HTML file the player cannot open (and some redirect
// to app-store URLs, which killed the app). Downloads are only offered for real media.
export function isDirectMediaUrl(url: string): boolean {
  if (/^file:/i.test(url)) return true;
  const path = url.split(/[?#]/)[0];
  return /\.(mp4|m4v|webm|mov|m3u8|mp3|m4a|aac|ogg|ogv)$/i.test(path);
}

export function formatDuration(seconds: number | null): string {
  if (!seconds) return '';
  const m = Math.round(seconds / 60);
  return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min';
}

// ---------- Downloads ----------
// Kept at module level so downloads continue, and keep reporting progress, when the screen is closed and reopened.

export const videoDir = (FileSystem.documentDirectory ?? '') + 'videos/';
const indexFile = (FileSystem.documentDirectory ?? '') + 'videos.json';

export type DownloadState = { pct: number; queued?: boolean; error?: string };

let saved: SavedVideo[] | null = null;
const states: Record<string, DownloadState> = {};
const queue: { ep: Episode; itemTitle: string }[] = [];
let active: { key: string; task: FileSystem.DownloadResumable } | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function subscribeDownloads(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function downloadStates(): Record<string, DownloadState> {
  return { ...states };
}

export async function loadSaved(): Promise<SavedVideo[]> {
  if (saved) return saved;
  try {
    const info = await FileSystem.getInfoAsync(indexFile);
    saved = info.exists ? JSON.parse(await FileSystem.readAsStringAsync(indexFile)) : [];
  } catch {
    saved = [];
  }
  return saved!;
}

async function writeSaved(list: SavedVideo[]) {
  saved = list;
  await FileSystem.writeAsStringAsync(indexFile, JSON.stringify(list));
  emit();
}

const prefsFile = (FileSystem.documentDirectory ?? '') + 'video-prefs.json';
export type VideoPrefs = {
  autoplay: boolean;
  /**
   * Keep playing when the app goes to the background, and shrink into the system's picture-in-picture window.
   * On by default: leaving a film mid-scene and coming back to a stopped player loses a place nobody chose to lose.
   * Needs the native flags — see the expo-video plugin in app.json.
   */
  background: boolean;
};

/** Bumped when a stored preference needs re-reading. 2 = `background` turned on by default. */
const PREFS_VERSION = 2;

const DEFAULT_PREFS: VideoPrefs = { autoplay: true, background: true };

export async function loadVideoPrefs(): Promise<VideoPrefs> {
  try {
    const info = await FileSystem.getInfoAsync(prefsFile);
    if (info.exists) {
      const stored = JSON.parse(await FileSystem.readAsStringAsync(prefsFile)) as Partial<VideoPrefs> & {
        version?: number;
      };
      // A version-1 file was written while the default was *off*, so a stored `false` there means "never touched
      // it" at least as often as it means "turned it off" — `toggleAutoplay` saved both fields at once. Adopting the
      // new default once, at the version boundary, honours the request without guessing per field. Anything saved
      // from here carries the version, so a `false` from then on is a real choice and is left alone.
      const migrated = (stored.version ?? 1) < PREFS_VERSION ? { ...stored, background: true } : stored;
      return { ...DEFAULT_PREFS, ...migrated };
    }
  } catch {}
  return { ...DEFAULT_PREFS };
}

export async function saveVideoPrefs(prefs: VideoPrefs) {
  try {
    await FileSystem.writeAsStringAsync(prefsFile, JSON.stringify({ ...prefs, version: PREFS_VERSION }));
  } catch {}
}

export function savedUri(v: SavedVideo): string {
  return videoDir + v.file;
}

export async function deleteSaved(key: string) {
  const list = await loadSaved();
  const v = list.find((x) => x.key === key);
  if (v) {
    try {
      await FileSystem.deleteAsync(savedUri(v), { idempotent: true });
    } catch {}
  }
  delete states[key];
  await writeSaved(list.filter((x) => x.key !== key));
}

export function queueDownloads(eps: Episode[], itemTitle: string) {
  const have = new Set((saved || []).map((s) => s.key));
  for (const ep of eps) {
    const st = states[ep.key];
    if (have.has(ep.key) || (st && !st.error)) continue;
    // Safety net: player pages are HTML, so never hand them to the file downloader.
    if (!isDirectMediaUrl(ep.url)) {
      console.warn('[videos] not downloading a player page:', ep.url);
      continue;
    }
    states[ep.key] = { pct: 0, queued: true };
    queue.push({ ep, itemTitle });
  }
  emit();
  void pump();
}

export async function cancelDownload(key: string) {
  const i = queue.findIndex((q) => q.ep.key === key);
  if (i >= 0) queue.splice(i, 1);
  if (active && active.key === key) {
    try {
      await active.task.cancelAsync();
    } catch {}
  }
  delete states[key];
  emit();
}

async function pump() {
  if (active) return;
  const next = queue.shift();
  if (!next) return;
  const { ep, itemTitle } = next;
  const fileName = Date.now() + '-' + (ep.file.split('/').pop() || 'video.mp4').replace(/[^\w.-]+/g, '_');
  const dest = videoDir + fileName;
  states[ep.key] = { pct: 0 };
  emit();
  let lastPct = -1;
  try {
    await loadSaved();
    await FileSystem.makeDirectoryAsync(videoDir, { intermediates: true });
    const task = FileSystem.createDownloadResumable(ep.url, dest, ep.headers ? { headers: ep.headers } : {}, (p) => {
      const total = p.totalBytesExpectedToWrite > 0 ? p.totalBytesExpectedToWrite : ep.size ?? 0;
      if (total <= 0) return;
      const pct = Math.min(99, Math.floor((p.totalBytesWritten / total) * 100));
      if (pct !== lastPct && states[ep.key]) {
        lastPct = pct;
        states[ep.key] = { pct };
        emit();
      }
    });
    active = { key: ep.key, task };
    const res = await task.downloadAsync();
    if (!states[ep.key]) {
      // Cancelled.
      await FileSystem.deleteAsync(dest, { idempotent: true });
    } else if (!res || res.status < 200 || res.status >= 300) {
      throw new Error('Download failed (error ' + (res ? res.status : '?') + ').');
    } else {
      await writeSaved([
        {
          key: ep.key,
          itemId: ep.itemId,
          itemTitle,
          title: ep.title,
          season: ep.season,
          episode: ep.episode,
          file: fileName,
          size: ep.size,
          added: Date.now(),
        },
        ...(saved || []),
      ]);
      states[ep.key] = { pct: 100 };
    }
  } catch (e) {
    try {
      await FileSystem.deleteAsync(dest, { idempotent: true });
    } catch {}
    if (states[ep.key]) states[ep.key] = { pct: 0, error: e instanceof Error ? e.message : String(e) };
  } finally {
    active = null;
    emit();
    void pump();
  }
}
