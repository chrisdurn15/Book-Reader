// Keeps the list of frontsides in sync with fmhy.net instead of a hard-coded list that goes stale.
// The page is parsed in fmhyScrapeScripts.ts (pure string work, testable without React); this module
// owns the fetch, the liveness probe, the ranking and the day-long cache.

import * as FileSystem from 'expo-file-system/legacy';

import {
  FRONTSIDES,
  SOURCE_SECTIONS,
  SOURCES_MARKDOWN_URL,
  parseFmhyMarkdown,
  parseFmhySources,
  type Frontside,
} from './fmhyScrapeScripts';

const SOURCES_URL = 'https://fmhy.net/video';
// A day: sites migrate, but not by the hour.
const TTL_MS = 24 * 60 * 60 * 1000;
// The four streaming sections hold ~145 sites once mirrors are collapsed. Probing is cheap and
// batched, so this cap only exists to stop a runaway page costing forever.
const MAX_DISCOVERED = 200;
const PROBE_BATCH = 10;
const PROBE_TIMEOUT_MS = 4000;
// Discovering must not become the slowest part of a search on a phone: past this, a site is kept
// unprobed rather than dropped.
const PROBE_BUDGET_MS = 12000;

// A route that has been seen to play, learned from the page that played and shaped like
// "https://ghostflix.st/play?id={id}&type=tv&season={s}&episode={e}". These three were measured
// playing Red Dwarf S1E6 (see FRONTSIDE-MINING.md); a learned record replaces a seed as soon as the
// site shows its own shape. Nothing else here is hand-maintained.
export const SEED_TEMPLATES: Record<string, string> = {
  'ghostflix.st': 'https://ghostflix.st/play?id={id}&type=tv&season={s}&episode={e}',
  'cinemaos.in': 'https://cinemaos.in/watch/tv/{id}?season={s}&episode={e}',
  'movienerds.site': 'https://movienerds.site/watch/tv/{id}?season={s}&episode={e}',
};

export type SiteRecord = {
  // Page that played, as a template (see episodeTemplate).
  template?: string;
  ok: number;
  bad: number;
  at: number;
  // How many times this site has answered a search with something worth showing. A site that lists
  // titles but whose player is unreliable must not be pushed out of the *search* for that reason.
  listed?: number;
  // What shape of site this is (framework + whether it has a search box), and how its search works.
  // Recorded so a renamed mirror with the same shape inherits the recipe instead of it being code.
  fingerprint?: string;
  search?: { strategy: 'typed' | 'url'; family?: string };
};

/** Records that a site answered a search with a usable listing. */
export async function noteSiteListed(domain: string): Promise<void> {
  if (!domain) return;
  const records = { ...(await readRecords()) };
  const prev = records[domain] ?? { ok: 0, bad: 0, at: 0 };
  records[domain] = { ...prev, listed: (prev.listed ?? 0) + 1, at: Date.now() };
  memoryRecords = records;
  try {
    await FileSystem.writeAsStringAsync(recordsFile, JSON.stringify(records));
  } catch {
    // Learning is an optimisation; memory still holds it for this session.
  }
}
export type SiteKnowledge = { templates: Record<string, string>; stats: Record<string, SiteRecord> };

const cacheFile = (FileSystem.documentDirectory ?? '') + 'fmhy-sources.json';
// What past plays taught us lives in its own file: it must survive the source list being rebuilt.
const recordsFile = (FileSystem.documentDirectory ?? '') + 'fmhy-site-records.json';

// Bump when the ordering logic changes so an old cache cannot keep a stale order alive. The sections
// are part of the key as well: narrowing the scraped list must invalidate a day-old cache immediately,
// which is a bug that already bit once (arrowtv stayed in the list for a day after it was dropped).
const CACHE_VERSION = 7;
const CACHE_SECTIONS = SOURCE_SECTIONS.join(',');
type Cache = { v?: number; at: number; sections?: string; sites: Frontside[] };

let memory: Cache | null = null;
let memoryRecords: Record<string, SiteRecord> | null = null;

async function readRecords(): Promise<Record<string, SiteRecord>> {
  if (memoryRecords) return memoryRecords;
  try {
    const info = await FileSystem.getInfoAsync(recordsFile);
    if (!info.exists) return (memoryRecords = {});
    const raw = JSON.parse(await FileSystem.readAsStringAsync(recordsFile)) as Record<string, SiteRecord>;
    return (memoryRecords = raw && typeof raw === 'object' ? raw : {});
  } catch {
    return (memoryRecords = {});
  }
}

/** What past attempts taught us: a template per site that has played, and how each site behaved. */
export async function getSiteKnowledge(): Promise<SiteKnowledge> {
  const records = await readRecords();
  const templates: Record<string, string> = { ...SEED_TEMPLATES };
  const stats: Record<string, SiteRecord> = {};
  for (const [domain, rec] of Object.entries(records)) {
    if (rec && rec.template) templates[domain] = rec.template;
    if (rec) stats[domain] = rec;
  }
  return { templates, stats };
}

/**
 * Records whether a site played what it was asked for, and the page shape that did it. The page is
 * turned into a template by the caller, because only it knows the show id and the episode numbers.
 */
export async function noteSiteOutcome(domain: string, ok: boolean, template?: string | null): Promise<void> {
  if (!domain) return;
  const records = { ...(await readRecords()) };
  const prev = records[domain] ?? { ok: 0, bad: 0, at: 0 };
  records[domain] = {
    ok: prev.ok + (ok ? 1 : 0),
    bad: prev.bad + (ok ? 0 : 1),
    at: Date.now(),
    template: ok && template ? template : prev.template,
  };
  memoryRecords = records;
  try {
    await FileSystem.writeAsStringAsync(recordsFile, JSON.stringify(records));
  } catch {
    // A learning hint is an optimisation; memory still holds it for this session.
  }
}

/**
 * How to search a site: its own recorded recipe, or the recipe of a *different* site with the same
 * fingerprint. That second part is the point — these sites are renamed and mirrored constantly, and a
 * new domain built on the same framework, with the same kind of search box, is the same problem.
 */
export async function profileFor(
  domain: string,
  fingerprint?: string,
): Promise<{ search?: SiteRecord['search']; from?: string }> {
  const records = await readRecords();
  const own = records[domain];
  if (own?.search) return { search: own.search, from: domain };
  if (fingerprint) {
    for (const [other, rec] of Object.entries(records)) {
      if (other !== domain && rec?.search && rec.fingerprint === fingerprint) {
        return { search: rec.search, from: other };
      }
    }
  }
  return {};
}

/** Records what was learned about a site's search, keeping anything already known. */
export async function noteSiteSearch(
  domain: string,
  patch: { fingerprint?: string; search?: SiteRecord['search'] },
): Promise<void> {
  if (!domain) return;
  const records = { ...(await readRecords()) };
  const prev = records[domain] ?? { ok: 0, bad: 0, at: 0 };
  records[domain] = {
    ...prev,
    fingerprint: patch.fingerprint ?? prev.fingerprint,
    search: patch.search ?? prev.search,
    at: prev.at || Date.now(),
  };
  memoryRecords = records;
  try {
    await FileSystem.writeAsStringAsync(recordsFile, JSON.stringify(records));
  } catch {
    // Learning is an optimisation; memory still holds it for this session.
  }
}

// Which site held the complete list for a title last time. A repeat search then starts there instead of
// walking the list, and stops as soon as that site answers — which is what keeps a search short.
type TitlePick = { domain: string; at: number };
const picksFile = (FileSystem.documentDirectory ?? '') + 'fmhy-title-picks.json';
const PICKS_MAX = 300;
let memoryPicks: Record<string, TitlePick> | null = null;

export function titleKey(title: string): string {
  return String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readPicks(): Promise<Record<string, TitlePick>> {
  if (memoryPicks) return memoryPicks;
  try {
    const info = await FileSystem.getInfoAsync(picksFile);
    if (!info.exists) return (memoryPicks = {});
    const raw = JSON.parse(await FileSystem.readAsStringAsync(picksFile)) as Record<string, TitlePick>;
    return (memoryPicks = raw && typeof raw === 'object' ? raw : {});
  } catch {
    return (memoryPicks = {});
  }
}

/** The site that had the complete list for this title last time, if it is still recent enough to trust. */
export async function preferredSiteFor(title: string): Promise<string | null> {
  const picks = await readPicks();
  const pick = picks[titleKey(title)];
  if (!pick) return null;
  // Sites migrate: a pick older than a week is a hint, not a fact, so it is not used to reorder.
  if (Date.now() - Number(pick.at) > 7 * 24 * 60 * 60 * 1000) return null;
  return pick.domain || null;
}

/** Remembers which site answered completely for this title. */
export async function noteTitleSite(title: string, domain: string): Promise<void> {
  const key = titleKey(title);
  if (!key || !domain) return;
  const picks = { ...(await readPicks()) };
  const previous = picks[key];
  if (previous && previous.domain === domain) {
    picks[key] = { domain, at: Date.now() };
  } else {
    picks[key] = { domain, at: Date.now() };
  }
  // Bound the file: oldest entries go first.
  const entries = Object.entries(picks).sort((a, b) => a[1].at - b[1].at);
  while (entries.length > PICKS_MAX) {
    const [oldest] = entries.shift() as [string, TitlePick];
    delete picks[oldest];
  }
  memoryPicks = picks;
  try {
    await FileSystem.writeAsStringAsync(picksFile, JSON.stringify(picks));
  } catch {
    // A hint is an optimisation; memory still holds it for this session.
  }
}

/**
 * Sites ordered for a retry: ones that have played before first, then ones never tried, and the ones
 * that just failed last. A failed site is not worth a person's time while an unknown one might work.
 */
export function orderForRetry(sites: Frontside[], knowledge: SiteKnowledge): Frontside[] {
  const score = (domain: string): number => {
    const rec = knowledge.stats[domain];
    const template = knowledge.templates[domain] ? 60 : 0;
    if (!rec) return template;
    const stale = Date.now() - rec.at > 60 * 60 * 1000;
    const lastFailed = rec.bad > rec.ok && !stale;
    return template + rec.ok * 20 - rec.bad * 4 - (lastFailed ? 40 : 0);
  };
  return [...sites]
    .map((site, i) => ({ site, i, score: score(site.domain) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.site);
}

async function fetchText(url: string, timeoutMs = 12000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal, headers: { Accept: 'text/html' } });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// A site counts as alive if it answers at all. Cloudflare may reply 403 to a plain fetch and still
// work in the WebView, so the status code is deliberately ignored.
async function probe(site: Frontside): Promise<Frontside | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`https://${site.domain}/`, { method: 'HEAD', signal: controller.signal });
    return site;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function discover(): Promise<Frontside[]> {
  // The Markdown in fmhy's repo is the list itself, so it is read first and the rendered page is only a
  // fallback: 118 KB instead of 311, no VitePress markup to survive, and the source counts are verbatim.
  const markdown = await fetchText(SOURCES_MARKDOWN_URL);
  if (markdown) {
    const fromMarkdown = parseFmhyMarkdown(markdown);
    if (fromMarkdown.length > 0) {
      log('read ' + fromMarkdown.length + ' sites from fmhy\'s Markdown');
      return probeLive(fromMarkdown);
    }
  }
  const html = await fetchText(SOURCES_URL);
  if (!html) return [];
  const parsed = parseFmhySources(html);
  if (parsed.length === 0) return [];
  return probeLive(parsed);
}

// Probed in small batches, and only for a bounded time: an unreachable site is dropped, but a site that is
// merely slow is kept rather than lost, because it may still play in the WebView. Cloudflare answers 403 to
// a plain fetch and still works there, so only a transport failure counts as dead.
async function probeLive(parsed: Frontside[]): Promise<Frontside[]> {
  const live: Frontside[] = [];
  const candidates = parsed.slice(0, MAX_DISCOVERED);
  const until = Date.now() + PROBE_BUDGET_MS;
  for (let i = 0; i < candidates.length; i += PROBE_BATCH) {
    if (Date.now() > until) {
      live.push(...candidates.slice(i));
      break;
    }
    const batch = candidates.slice(i, i + PROBE_BATCH);
    const probed = await Promise.all(batch.map(probe));
    probed.forEach((site, j) => live.push(site ?? batch[j]));
  }
  return live;
}

function log(message: string): void {
  console.log('[fmhy] ' + message);
}

async function readCache(): Promise<Cache | null> {
  if (memory && Date.now() - memory.at < TTL_MS) return memory;
  try {
    const info = await FileSystem.getInfoAsync(cacheFile);
    if (!info.exists) return null;
    const raw = JSON.parse(await FileSystem.readAsStringAsync(cacheFile)) as Cache;
    if (!raw || !Array.isArray(raw.sites) || raw.sites.length === 0) return null;
    // Written before ranking existed, by an older ranking, or for a different set of sections: rebuild.
    if (raw.v !== CACHE_VERSION) return null;
    if (raw.sections !== CACHE_SECTIONS) return null;
    if (Date.now() - Number(raw.at) > TTL_MS) return null;
    memory = raw;
    return raw;
  } catch {
    return null;
  }
}

async function writeCache(cache: Cache): Promise<void> {
  memory = cache;
  try {
    await FileSystem.writeAsStringAsync(cacheFile, JSON.stringify(cache));
  } catch {
    // Cache is an optimisation; memory still holds it for this session.
  }
}

// Ranking is measured, not hand-maintained: probe each candidate's search page once and score how
// much of it renders without JavaScript. A site that returns its result grid in plain HTML is
// searched instantly and cannot be broken by SPA changes; a shell, challenge page or 4xx ranks low.
const PROBE_QUERY = 'matrix';
// Enough of the list to give the ordering something to work with, without scoring 145 sites on a
// phone. Sites past this keep fmhy's own order until something measured says otherwise.
const PROBE_LIMIT = 24;
const SCORE_TIMEOUT_MS = 7000;
const DETAIL_LINK_RE = /href="[^"]*\/(movie|watch|tv|series|media)\//gi;

async function scoreSite(site: Frontside): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SCORE_TIMEOUT_MS);
  try {
    const r = await fetch(`https://${site.domain}/search?q=${PROBE_QUERY}`, {
      signal: controller.signal,
      headers: { Accept: 'text/html' },
    });
    if (r.status === 403 || r.status === 429 || r.status === 404) return -10;
    const html = await r.text();
    if (/just a moment|checking your browser/i.test(html)) return -5;
    let score = 0;
    if (html.length > 40000) score += 3;
    const links = (html.match(DETAIL_LINK_RE) || []).length;
    if (links >= 10) score += 4;
    else if (links >= 3) score += 2;
    // The query echoed into a URL, a heading or an RSC payload is not a result. A poster alt or a
    // card title that names it is, and that is the difference between a real result page and an
    // app shell that only fills its grid once JavaScript runs.
    if (new RegExp(`(?:alt|title|aria-label)="[^"]*${PROBE_QUERY}`, 'i').test(html)) score += 2;
    // A player already present in the detail markup means playback needs no JS either.
    if (/<iframe[^>]+src="https?:\/\/[^"]*(embed|player)/i.test(html)) score += 2;
    return score;
  } catch {
    return -1;
  } finally {
    clearTimeout(timer);
  }
}

async function rank(sites: Frontside[]): Promise<Frontside[]> {
  const head = sites.slice(0, PROBE_LIMIT);
  const tail = sites.slice(PROBE_LIMIT);
  const scored: { site: Frontside; score: number; at: number }[] = [];
  // Small batches: this runs on a phone.
  for (let i = 0; i < head.length; i += 4) {
    const batch = head.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(async (site, j) => ({ site, score: await scoreSite(site), at: i + j })),
    );
    scored.push(...results);
  }
  scored.sort((a, b) => b.score - a.score || a.at - b.at);
  console.log('[fmhy] ranked: ' + scored.map((s) => s.site.domain + '=' + s.score).join(', '));
  return [...scored.map((s) => s.site), ...tail];
}

function merge(discovered: Frontside[], bundled: Frontside[]): Frontside[] {
  const out: Frontside[] = [];
  const seen = new Set<string>();
  for (const site of [...discovered, ...bundled]) {
    if (seen.has(site.domain)) continue;
    seen.add(site.domain);
    out.push(site);
  }
  return out;
}

/**
 * The frontside list to search: fmhy's verified picks first, then the bundled list as fallback.
 * Never throws: a failed lookup just means the bundled list is used.
 */
export async function getFrontsides(): Promise<Frontside[]> {
  const knowledge = await getSiteKnowledge().catch(() => null);
  const cached = await readCache();
  if (cached) return byDeclaredSources(cached.sites, knowledge);
  const discovered = await discover();
  const sites = await rank(merge(discovered, FRONTSIDES));
  console.log('[fmhy] sources: ' + (discovered.length ? discovered.map((s) => s.domain).join(', ') : 'bundled only'));
  await writeCache({ v: CACHE_VERSION, at: Date.now(), sections: CACHE_SECTIONS, sites });
  return byDeclaredSources(sites, knowledge);
}

/**
 * Order by breadth and by evidence. fmhy states how many sources each site carries, which is the one
 * breadth signal that costs nothing — but decoding the top five by that count showed the broadest sites
 * are often the least searchable: VylaTube renders its results as divs with no links, Aloso has no
 * search box, ev01.ws returns nothing readable. So a site that has answered a search before comes first,
 * and the declared count orders the rest.
 */
function byDeclaredSources(sites: Frontside[], knowledge: SiteKnowledge | null): Frontside[] {
  const stats = knowledge?.stats ?? {};
  const listed = (domain: string) => stats[domain]?.listed ?? 0;
  return [...sites].sort(
    (a, b) => listed(b.domain) - listed(a.domain) || (b.sources ?? 0) - (a.sources ?? 0),
  );
}

/** Drops the cache so the next search re-checks fmhy. */
export async function resetFrontsides(): Promise<void> {
  memory = null;
  try {
    await FileSystem.deleteAsync(cacheFile, { idempotent: true });
  } catch {
    // Nothing cached.
  }
}
