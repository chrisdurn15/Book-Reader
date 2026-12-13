// The rotating provider layer: a registry of resolvers, kept honest by the policy in `sources-policy.ts`.
//
// Hosts rotate faster than binaries ship, so providers are data here rather than branches in the code
// path. Each resolve records an outcome against the provider *and the title*, which is what lets the
// proven quarantine rules work: a 4xx is definitive and fails fast so a working provider can take over,
// a success clears the streak, and a provider with no data ranks alongside the healthy ones.

import type { ResolvedMedia } from './resolvers';
import { resolveVidLink, resolveVixSrc } from './resolvers';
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

export type Provider = {
  id: string;
  kind: 'resolver';
  /** Lower runs first. Configured priority is authoritative and wins every tie. */
  priority: number;
  enabled: boolean;
  resolve: (tmdbId: string, season: number | null, episode: number | null) => Promise<ResolvedMedia | null>;
  note?: string;
};

/** The registry. A new provider is one entry, once its protocol is known. */
export const PROVIDERS: Provider[] = [
  { id: 'vidlink', kind: 'resolver', priority: 10, enabled: true, resolve: resolveVidLink },
  { id: 'vixsrc', kind: 'resolver', priority: 20, enabled: true, resolve: resolveVixSrc },
  {
    id: 'movy',
    kind: 'resolver',
    priority: 40,
    enabled: false,
    resolve: async () => null,
    note: 'streamcrypto/enc2 not implemented; its API refuses the dev network',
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
 * The episode, from the first provider that answers. `avoid` holds stream hosts that have just refused
 * the player: a shared CDN fails the same way twice, so a provider whose only answer lives there is kept
 * as a last resort rather than trusted.
 */
export async function resolveEpisode(
  tmdbId: string,
  season: number | null,
  episode: number | null,
  avoid: Set<string> = new Set(),
): Promise<ResolvedMedia | null> {
  const titleKey = tmdbId + (season != null ? ':' + season + ':' + episode : ':movie');
  let fallback: ResolvedMedia | null = null;
  for (const provider of orderedProviders()) {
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
  return fallback ? { ...fallback, providerId: fallback.providerId } : null;
}
