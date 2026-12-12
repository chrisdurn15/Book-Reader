// Keeps the list of frontsides in sync with fmhy.net instead of a hard-coded list that goes stale.
//
// fmhy.net/video is a server-rendered VitePress page. Inside the "Streaming Sites" headings, the
// **bold** entries are the curated picks (the plain links next to them are mirrors and clones), so
// only those are collected. Each candidate is then probed once and the result is cached for a day.
// If fmhy is unreachable, the bundled list in fmhyScrapeScripts.ts is used unchanged.

import * as FileSystem from 'expo-file-system/legacy';

import { FRONTSIDES, type Frontside } from './fmhyScrapeScripts';

const SOURCES_URL = 'https://fmhy.net/video';
// Sections whose bold entries are normal streaming frontends we can drive with ?q=.
const SECTIONS = ['stream-aggregators', 'p-stream-forks', 'dedicated-server', 'multi-server'];
// A day: sites migrate, but not by the hour.
const TTL_MS = 24 * 60 * 60 * 1000;
// Probing is parallel, but keep the search snappy. The list is ~40 curated sites; taking only the
// first few of them is what hid ghostflix.st, which plays what the busiest sites cannot.
const MAX_DISCOVERED = 40;
const PROBE_TIMEOUT_MS = 6000;

// A route that has been seen to play, learned from the page that played and shaped like
// "https://ghostflix.st/play?id={id}&type=tv&season={s}&episode={e}". Seeded entries are best guesses
// that the first success replaces; nothing else here is hand-maintained.
export const SEED_TEMPLATES: Record<string, string> = {
  'ghostflix.st': 'https://ghostflix.st/play?id={id}&type=tv&season={s}&episode={e}',
};

export type SiteRecord = {
  // Page that played, as a template (see episodeTemplate).
  template?: string;
  ok: number;
  bad: number;
  at: number;
};
export type SiteKnowledge = { templates: Record<string, string>; stats: Record<string, SiteRecord> };

// Hosts that are directories, social links or DRM services rather than scrapeable frontends.
const BLOCKED = [
  'youtube.com', 'youtu.be', 'twitch.tv', 'reddit.com', 'github.com', 'githubusercontent.com',
  'discord.gg', 'discord.com', 't.me', 'telegram.me', 'linktr.ee', 'google.com', 'justwatch.com',
  'tubitv.com', 'plex.tv', 'pluto.tv', 'amazon.com', 'roku.com', 'sling.com', 'cocytube',
  'kosmi.io', 'vaughn.live', 'rentry.co', 'fmhy.net', 'wikipedia.org', 'imdb.com', 'tmdb.org',
  'trakt.tv', 'letterboxd.com', 'reelgood.com', 'apple.com', 'netflix.com',
];

const cacheFile = (FileSystem.documentDirectory ?? '') + 'fmhy-sources.json';
// What past plays taught us lives in its own file: it must survive the source list being rebuilt.
const recordsFile = (FileSystem.documentDirectory ?? '') + 'fmhy-site-records.json';

// Bump when the ordering logic changes so an old cache cannot keep a stale order alive.
const CACHE_VERSION = 4;
type Cache = { v?: number; at: number; sites: Frontside[] };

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

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

function isBlocked(host: string): boolean {
  return BLOCKED.some((b) => host === b || host.endsWith('.' + b));
}

// The slice of the page between this heading and the next h2/h3.
function sectionSlice(html: string, id: string): string {
  const open = new RegExp(`<h[23][^>]*id="${id}"[^>]*>`, 'i').exec(html);
  if (!open) return '';
  const from = open.index + open[0].length;
  const rest = html.slice(from);
  const next = rest.search(/<h[23][^>]*id="/i);
  return next >= 0 ? rest.slice(0, next) : rest;
}

// Only anchors wrapped in <strong>: those are the curated entries, not mirrors.
function strongLinks(html: string): string[] {
  const out: string[] = [];
  const re = /<strong[^>]*>([\s\S]*?)<\/strong>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = /<a[^>]+href="(https?:\/\/[^"]+)"/i.exec(m[1]);
    if (href) out.push(href[1]);
  }
  return out;
}

export function parseFmhySources(html: string): Frontside[] {
  const found: Frontside[] = [];
  const seen = new Set<string>();
  for (const id of SECTIONS) {
    for (const url of strongLinks(sectionSlice(html, id))) {
      const host = hostOf(url);
      if (!host || seen.has(host) || isBlocked(host)) continue;
      seen.add(host);
      found.push({ name: host, domain: host, searchPath: '/search/?q=' });
    }
  }
  return found;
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
  const html = await fetchText(SOURCES_URL);
  if (!html) return [];
  const parsed = parseFmhySources(html);
  if (parsed.length === 0) return [];
  const probes = await Promise.all(parsed.slice(0, MAX_DISCOVERED).map(probe));
  return probes.filter((s): s is Frontside => !!s);
}

async function readCache(): Promise<Cache | null> {
  if (memory && Date.now() - memory.at < TTL_MS) return memory;
  try {
    const info = await FileSystem.getInfoAsync(cacheFile);
    if (!info.exists) return null;
    const raw = JSON.parse(await FileSystem.readAsStringAsync(cacheFile)) as Cache;
    if (!raw || !Array.isArray(raw.sites) || raw.sites.length === 0) return null;
    // Written before ranking existed, or by an older ranking: rebuild it.
    if (raw.v !== CACHE_VERSION) return null;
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
const PROBE_LIMIT = 12;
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
  const knowledge = await getSiteKnowledge();
  const cached = await readCache();
  // A site that has played before is worth trying before one that has never worked, whatever its
  // markup looks like: that ordering is measured, not hand-maintained.
  if (cached) return orderForRetry(cached.sites, knowledge);
  const discovered = await discover();
  const sites = await rank(merge(discovered, FRONTSIDES));
  console.log('[fmhy] sources: ' + (discovered.length ? discovered.map((s) => s.domain).join(', ') : 'bundled only'));
  await writeCache({ v: CACHE_VERSION, at: Date.now(), sites });
  return orderForRetry(sites, knowledge);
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
