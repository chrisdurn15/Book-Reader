// Which streaming services a region has, asked rather than remembered.
//
// TITLE-CARDS-SERVICES.md §1 is the lesson worth keeping: the ids behind a service are data, not constants.
// Its own first pass got two labels wrong by guessing, and a tier rename silently changes what a shelf means.
// So the ids used by the home shelves are looked up from TMDB's own provider list — which is keyless and also
// supplies the logo — and the known numbers survive only as a fallback for when the lookup fails.
//
// The list is cached for a day: services appear and retire on a scale of months, and a request per launch to
// learn what has not changed would be waste.

// Loaded on demand: this module is also exercised under plain node, where React Native's file system does
// not exist. Without it the list is simply not cached between launches.
type FsModule = typeof import('expo-file-system/legacy');
let fsModule: FsModule | null | undefined;

async function fileSystem(): Promise<FsModule | null> {
  if (fsModule !== undefined) return fsModule;
  try {
    fsModule = (await import('expo-file-system/legacy')) as FsModule;
  } catch {
    fsModule = null;
  }
  return fsModule;
}

export type WatchProvider = {
  id: number;
  name: string;
  /** The service's own mark, for a shelf header. Empty when TMDB has none. */
  logo: string;
};

let cacheFile = 'watch-providers.json';
const TTL_MS = 24 * 60 * 60 * 1000;
const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

type Cache = { at: number; region: string; providers: WatchProvider[] };

let memory: Cache | null = null;

/** The services for a region, newest list first: `watch/providers/tv` is the superset that matters here. */
export async function listWatchProviders(region = 'US'): Promise<WatchProvider[]> {
  if (memory && memory.region === region && Date.now() - memory.at < TTL_MS) return memory.providers;

  const fs = await fileSystem();
  if (fs) {
    cacheFile = (fs.documentDirectory ?? '') + 'watch-providers.json';
    try {
      const info = await fs.getInfoAsync(cacheFile);
      if (info.exists) {
        const cached = JSON.parse(await fs.readAsStringAsync(cacheFile)) as Cache;
        if (cached?.region === region && Date.now() - cached.at < TTL_MS && cached.providers?.length) {
          memory = cached;
          return cached.providers;
        }
      }
    } catch {
      // A missing cache is not an error.
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const r = await fetch('https://db.wecollege.net/3/watch/providers/tv?watch_region=' + region + '&language=en', {
      signal: controller.signal,
      headers: { Accept: 'application/json', 'User-Agent': UA },
    });
    if (!r.ok) return [];
    const json = await r.json();
    const providers: WatchProvider[] = [];
    const seen = new Set<number>();
    for (const row of json?.results ?? []) {
      const id = Number(row?.provider_id);
      if (!Number.isFinite(id) || seen.has(id)) continue;
      const name = String(row?.provider_name ?? '').trim();
      if (!name) continue;
      seen.add(id);
      providers.push({ id, name, logo: row?.logo_path ? 'https://image.tmdb.org/t/p/w92' + row.logo_path : '' });
    }
    if (providers.length > 0) {
      memory = { at: Date.now(), region, providers };
      if (fs) void fs.writeAsStringAsync(cacheFile, JSON.stringify(memory)).catch(() => {});
    }
    return providers;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The id for a service by name, with the aliases the list actually uses ("Prime Video", not "Amazon Prime
 * Video"). Returns null when the region does not carry it, which is the honest answer: a shelf for a service
 * the region does not have would be empty.
 */
export function providerIdFor(providers: WatchProvider[], name: string): number | null {
  const wanted = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const match = providers.find((p) => p.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === wanted);
  if (match) return match.id;
  // A tier suffix ("Netflix Standard with Ads") is the same catalogue, so fall back to a prefix match.
  const loose = providers.find((p) => p.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().startsWith(wanted));
  return loose ? loose.id : null;
}
