// The rotating provider layer: a registry of resolvers, kept honest by the policy in `sources-policy.ts`.
//
// Hosts rotate faster than binaries ship, so providers are data here rather than branches in the code
// path. Each resolve records an outcome against the provider *and the title*, which is what lets the
// proven quarantine rules work: a 4xx is definitive and fails fast so a working provider can take over,
// a success clears the streak, and a provider with no data ranks alongside the healthy ones.

import type { ResolvedMedia } from './resolvers';
import {
  resolveMovy,
  resolvePlavio,
  resolveRivestream,
  resolveVidBolt,
  resolveVidLink,
  resolveVidPrime,
  resolveVixSrc,
} from './resolvers';
import {
  classifyFailure,
  emptyHealth,
  isQuarantined,
  orderProviders,
  withFailure,
  withSuccess,
  type FailureClass,
  type Health,
} from './sources-policy';

/** Fifteen seconds for the whole provider chain, not fifteen per provider. */
export const RESOLVE_BUDGET_MS = 15000;

export type Provider = {
  id: string;
  kind: 'resolver';
  /** Lower runs first. Configured priority is authoritative and wins every tie. */
  priority: number;
  enabled: boolean;
  resolve: (tmdbId: string, season: number | null, episode: number | null) => Promise<ResolvedMedia | null>;
  note?: string;
};

/**
 * The registry. A new provider is one entry, once its protocol is known. Priority follows measured
 * delivery, not protocol elegance: the sweep found VixSrc answering with bytes from a network where
 * VidLink's CDN refuses every request, so VixSrc runs first and VidLink follows.
 */
export const PROVIDERS: Provider[] = [
  { id: 'vixsrc', kind: 'resolver', priority: 10, enabled: true, resolve: resolveVixSrc },
  { id: 'vidlink', kind: 'resolver', priority: 20, enabled: true, resolve: resolveVidLink },
  // Tier 1, added 2026-12-18. Priorities follow the measured resolve time, fastest first:
  // VidPrime 26-130 ms, Rivestream 100-160 ms, VidBolt 0.4-1.1 s, Movy 0.7-0.8 s, PlavioHD 7.5-17 s.
  { id: 'vidprime', kind: 'resolver', priority: 30, enabled: true, resolve: resolveVidPrime },
  { id: 'rivestream', kind: 'resolver', priority: 40, enabled: true, resolve: resolveRivestream },
  { id: 'vidbolt', kind: 'resolver', priority: 50, enabled: true, resolve: resolveVidBolt },
  { id: 'movy', kind: 'resolver', priority: 60, enabled: true, resolve: resolveMovy },
  {
    id: 'plavio',
    kind: 'resolver',
    priority: 90,
    enabled: true,
    resolve: resolvePlavio,
    note: 'a Stremio add-on, 8-17 s per title: last resort only',
  },
];

const health = new Map<string, Health>();

function healthOf(id: string): Health {
  let entry = health.get(id);
  if (!entry) {
    entry = emptyHealth();
    health.set(id, entry);
  }
  return entry;
}

export function healthFor(id: string): Health {
  return { ...healthOf(id) };
}

export function providerHealth(): { id: string; quarantined: boolean; streak: number; lastClass: FailureClass | null }[] {
  return PROVIDERS.map((p) => ({
    id: p.id,
    quarantined: isQuarantined(healthOf(p.id)),
    streak: healthOf(p.id).streak,
    lastClass: healthOf(p.id).lastClass,
  }));
}

export function noteProviderFailure(id: string, failure: FailureClass, titleKey = ''): void {
  if (!PROVIDERS.some((p) => p.id === id)) return;
  health.set(id, withFailure(healthOf(id), failure, titleKey));
}

export function noteProviderSuccess(id: string, resolveMs: number): void {
  if (!PROVIDERS.some((p) => p.id === id)) return;
  health.set(id, withSuccess(healthOf(id), resolveMs));
}

/** Reports a failure described only by its message, for callers that have no status code. */
export function noteProviderMessage(id: string, message: string, titleKey = ''): void {
  noteProviderFailure(id, classifyFailure(message), titleKey);
}

export function orderedProviders(): Provider[] {
  return orderProviders(
    PROVIDERS.filter((p) => p.enabled),
    healthOf,
  );
}

/**
 * Sweep the registry against two fixtures — a film and an episode — so the health records reflect this
 * device's network rather than a hope. Runs once per launch (four resolves, a few hundred ms) and never
 * blocks playback: it only updates the ordering for next time.
 *
 * A provider that resolves but whose CDN the player cannot reach counts as answering: the refusal is
 * evidence about the network, not about the provider, which is the whole point of the `ok-no-bytes`
 * class in SOURCE-ROTATION.md.
 */
export async function sweepProviders(): Promise<{ id: string; ok: boolean; ms: number; durationSec: number | null }[]> {
  const fixtures = [
    { season: null as number | null, episode: null as number | null },
    { season: 1 as number | null, episode: 6 as number | null },
  ];
  const out: { id: string; ok: boolean; ms: number; durationSec: number | null }[] = [];
  // Slow, last-resort providers (PlavioHD: 8-17 s a resolve) are not worth two fixtures at launch; the
  // registry's health records for them are learned from real plays instead.
  for (const provider of PROVIDERS.filter((p) => p.enabled && p.priority < 80)) {
    for (const fixture of fixtures) {
      const started = Date.now();
      try {
        const answer = await provider.resolve('326', fixture.season, fixture.episode);
        const ms = Date.now() - started;
        const advert = answer?.durationSeconds != null && answer.durationSeconds < 300;
        if (answer && !advert) {
          noteProviderSuccess(provider.id, ms);
        } else {
          noteProviderFailure(provider.id, 'transient', 'sweep:' + JSON.stringify(fixture));
        }
        out.push({ id: provider.id, ok: !!answer && !advert, ms, durationSec: answer?.durationSeconds ?? null });
      } catch (e) {
        noteProviderFailure(provider.id, classifyFailure(e instanceof Error ? e.message : String(e)), 'sweep');
        out.push({ id: provider.id, ok: false, ms: Date.now() - started, durationSec: null });
      }
    }
  }
  return out;
}

/**
 * The episode, from the first provider that answers. `avoid` holds stream hosts that have just refused
 * the player: a shared CDN fails the same way twice, so a provider whose only answer lives there is kept
 * as a last resort rather than trusted.
 *
 * `preferFile` asks for something that can be saved as a file. An HLS playlist is a list of segments, not a
 * video, so a download cannot simply fetch it — those answers are skipped and the next provider is asked.
 */
export async function resolveEpisode(
  tmdbId: string,
  season: number | null,
  episode: number | null,
  avoid: Set<string> = new Set(),
  options: { preferFile?: boolean } = {},
): Promise<ResolvedMedia | null> {
  const titleKey = tmdbId + (season != null ? ':' + season + ':' + episode : ':movie');
  let fallback: ResolvedMedia | null = null;
  let playlist: ResolvedMedia | null = null;
  // The whole search is bounded: the fastest providers answer in well under a second, so if none has
  // after fifteen the person is better served by an honest failure than by waiting on the last one.
  const deadline = Date.now() + RESOLVE_BUDGET_MS;
  for (const provider of orderedProviders()) {
    if (Date.now() > deadline) break;
    const started = Date.now();
    let answer: ResolvedMedia | null = null;
    try {
      answer = await provider.resolve(tmdbId, season, episode);
    } catch (e) {
      noteProviderFailure(provider.id, classifyFailure(e instanceof Error ? e.message : String(e)), titleKey);
      continue;
    }
    if (!answer) {
      // No answer is not proof of a dead provider — it may simply not carry this title.
      noteProviderFailure(provider.id, 'transient', titleKey);
      continue;
    }
    // A playlist is not a file: keep it aside, in case nothing offers one.
    if (options.preferFile && isPlaylist(answer.url)) {
      playlist = playlist ?? answer;
      continue;
    }
    const host = (answer.url.match(/^https?:\/\/([^/?#]+)/i) ?? [])[1]?.toLowerCase() ?? '';
    if (host && avoid.has(host)) {
      fallback = fallback ?? answer;
      continue;
    }
    // An episode is minutes long; a provider reporting seconds is serving an advert.
    if (answer.durationSeconds != null && answer.durationSeconds < 300) {
      noteProviderFailure(provider.id, 'server-error', titleKey);
      continue;
    }
    noteProviderSuccess(provider.id, Date.now() - started);
    return { ...answer, providerId: provider.id };
  }
  const best = fallback ?? playlist;
  return best ? { ...best, providerId: best.providerId } : null;
}

/** A URL that names a playlist of segments rather than one file. */
export function isPlaylist(url: string): boolean {
  const path = String(url ?? '').split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.m3u8') || path.endsWith('.m3u') || /\/playlist\//.test(path)) return true;
  // Wrappers (`layoutofnon.lol/proxy?url=…m3u8`) carry the target in their query: the answer is the target's.
  try {
    const inner = new URL(url).searchParams.get('url');
    if (inner) {
      const innerPath = inner.split(/[?#]/)[0].toLowerCase();
      if (innerPath.endsWith('.m3u8') || innerPath.endsWith('.m3u') || /\/playlist\//.test(innerPath)) return true;
    }
  } catch {
    // not a URL
  }
  return false;
}
