/**
 * MirrorUpdater — keeps the Anna's Archive mirror list "live".
 *
 * Anna's Archive rotates its front-end domain frequently (annas-archive.li,
 * .se, .cc, .org, .is, .at, …). Hardcoding a domain means a weekly rotation
 * silently breaks search. This module:
 *
 *   1. Loads the last-known-good mirror persisted by a previous run.
 *   2. Optionally fetches a small, remote, community-maintained "current
 *      mirrors" JSON and merges any new domains into the seed list (never
 *      dropping working entries).
 *   3. Probes candidate domains to discover the one that is *currently*
 *      live, persisting it for the next search.
 *
 * Design notes:
 *   - Probes are SEQUENTIAL (don't hammer Cloudflare in parallel) with a small
 *     random delay between them.
 *   - A probe is a cheap liveness check (GET /search?q=__ping__). It detects a
 *     Cloudflare challenge page and HTTP failures, but does NOT run a full
 *     search — the real search later confirms the mirror.
 *   - Persistence is best-effort JSON under documentsDirectory.
 *   - The remote update URL is a seed: set it to a real community-maintained
 *     JSON endpoint to enable automatic list refreshes.
 */

import * as FileSystem from 'expo-file-system/legacy';
import { isChallengePage } from './mirror-engine';

export interface MirrorConfig {
  /** Community-maintained "current mirrors" JSON URL. Fail-soft if unreachable. */
  remoteUpdateUrl: string;
  /** Candidate TLDs to probe for the active Anna's Archive domain. */
  probeTlds: string[];
  /** Timeout for a single liveness probe. */
  probeTimeoutMs: number;
  /** Minimum delay between probes (ms). */
  probeDelayMs: number;
  /** Max number of domains to probe before giving up. */
  probeMax: number;
  /** Persist file location (full path). */
  persistFile: { uri: string };
}

const DEFAULT_CONFIG: MirrorConfig = {
  // ⚠️ Replace with a real, stable, community-maintained JSON endpoint (e.g. a
  //     pinned GitHub raw file) to enable automatic list refreshes. Left as a
  //     placeholder so the updater still works purely from local probing.
  remoteUpdateUrl: 'https://raw.githubusercontent.com/BookReader/annas-mirrors/main/mirrors.json',
  probeTlds: [
    'li', 'se', 'cc', 'org', 'is', 'at', 'us', 'de', 'to', 'uk', 'eu',
    'info', 'net', 'biz', 'co', 'xyz', 'com', 'ru', 'ws', 'one',
  ],
  probeTimeoutMs: 8_000,
  probeDelayMs: 500,
  probeMax: 8,
  persistFile: { uri: `${FileSystem.documentDirectory || ''}annas-mirror.json` },
};

export interface MirrorState {
  active: string | null;
  /** Which domain was authoritative for the persisted entry. */
  source: 'persisted' | 'remote' | 'probed' | 'none';
  /** Hostname the probe found active (e.g. "annas-archive.li"). */
  discoveredTld?: string;
  /** When the active mirror was last updated (epoch ms). */
  updatedAt: number;
  /** How long ago the active mirror was confirmed healthy (epoch ms, 0 = unknown). */
  lastSuccessAt: number;
}

export interface MirrorDiscovery {
  active: string | null;
  /** True if the active mirror changed during this call. */
  changed: boolean;
  source: MirrorState['source'];
  discoveredTld?: string;
}

function stripHost(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

export class MirrorUpdater {
  private config: MirrorConfig;
  private persistFile: { uri: string };
  private persisting?: ReturnType<typeof setTimeout>;
  private onChange?: (state: MirrorState) => void;

  constructor(
    config: MirrorConfig = DEFAULT_CONFIG,
    onChange?: (state: MirrorState) => void,
  ) {
    this.config = config;
    this.persistFile = config.persistFile;
    this.onChange = onChange;
  }

  getConfig(): MirrorConfig {
    return this.config;
  }

  /**
   * Discover the currently-active mirror and persist it.
   *
   * Order:
   *   1. Return the persisted active mirror if it still looks healthy enough.
   *   2. Fetch + merge the remote community list (adds candidate domains only).
   *   3. Probe candidate domains; use the first that is live without a challenge.
   *   4. Persist whatever we resolved.
   */
  async discover(): Promise<MirrorDiscovery> {
    const state = await this.loadState();
    let changed = false;
    let resolutionSource: MirrorState['source'] = state.source;
    let discoveredTld: string | undefined = state.active ? stripHost(state.active) : undefined;

    try {
      await this.mergeRemoteList();
    } catch {
      // Remote list is optional — ignore and keep probing with the seed list.
    }

    const active = await this.resolveActive(state);
    if (active && (active !== state.active || resolutionSource !== state.source)) {
      changed = true;
      resolutionSource = 'probed';
      await this.saveState({
        active,
        source: resolutionSource,
        discoveredTld,
        updatedAt: Date.now(),
        lastSuccessAt: Date.now(),
      });
      discoveredTld = stripHost(active);
    }

    this.emit(state);
    return { active, changed, source: resolutionSource, discoveredTld };
  }

  /**
   * Cheap liveness probe for a candidate domain. Returns true only if the
   * mirror answered with real HTML (no Cloudflare challenge, not an error).
   */
  private async probeTld(tld: string): Promise<boolean> {
    const url = `https://annas-archive.${tld}/search?q=__ping__&display=table`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.probeTimeoutMs);
    const headers = {
      'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0)',
      Accept: 'text/html',
    };
    try {
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) return false;
      const text = await res.text();
      if (isChallengePage(text)) return false;
      return text.length > 2000;
    } catch {
      return false;
    }
  }

  /** Pick the active mirror: prefer a still-healthy persisted one, else probe. */
  private async resolveActive(state: MirrorState): Promise<string | null> {
    // If the persisted mirror was confirmed healthy recently, trust it.
    if (state.active && state.lastSuccessAt > Date.now() - 6 * 60_000) {
      return state.active;
    }

    // Probe candidate domains sequentially.
    let probed = 0;
    for (const tld of this.config.probeTlds) {
      if (probed >= this.config.probeMax) break;
      // If this tld is already known-active, we're done.
      if (state.active && tld === stripHost(state.active)) break;
      if (await this.probeTld(tld)) {
        return `https://annas-archive.${tld}`;
      }
      probed++;
      await this.sleep(this.config.probeDelayMs);
    }
    return null;
  }

  /**
   * Fetch the remote community mirror list and merge any new domains into the
   * probe candidate pool. Never drops working entries.
   */
  private async mergeRemoteList(): Promise<void> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8_000);
      const res = await fetch(this.config.remoteUpdateUrl, { signal: controller.signal });
      clearTimeout(timeout);
      if (!res.ok) return;
      const text = await res.text();
      const parsed = JSON.parse(text);
      const urls: string[] = Array.isArray(parsed)
        ? parsed
        : parsed?.domains ?? parsed?.mirrors ?? parsed?.annas ?? [];
      for (const raw of urls) {
        if (!raw || typeof raw !== 'string') continue;
        const url = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        const host = url.toLowerCase();
        if (host.includes('libgen') || host.includes('zlib') || host.includes('1lib')) continue;
        if (!host.includes('annas-archive')) continue;
        if (!this.config.probeTlds.includes(host.replace('annas-archive.', ''))) {
          this.config.probeTlds.push(host.replace('annas-archive.', ''));
        }
      }
    } catch {
      // Remote list unreachable — ignore.
    }
  }

  private async loadState(): Promise<MirrorState> {
    try {
      const data = await FileSystem.readAsStringAsync(this.persistFile.uri);
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed.active === 'string' && parsed.active) {
        return {
          active: parsed.active,
          source: parsed.source === 'remote' ? 'remote' : 'persisted',
          discoveredTld: parsed.discoveredTld,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
          lastSuccessAt: typeof parsed.lastSuccessAt === 'number' ? parsed.lastSuccessAt : 0,
        };
      }
    } catch {
      // No persisted state yet.
    }
    return {
      active: null,
      source: 'none',
      discoveredTld: undefined,
      updatedAt: 0,
      lastSuccessAt: 0,
    };
  }

  private async saveState(state: MirrorState): Promise<void> {
    await FileSystem.makeDirectoryAsync(this.persistFile.uri, { intermediates: true }).catch(() => {});
    await FileSystem.writeAsStringAsync(this.persistFile.uri, JSON.stringify(state, null, 2));
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private emit(state: MirrorState): void {
    this.onChange?.(state);
  }

  /** Cancel any in-flight persistence (e.g. on app background). */
  flush(): void {
    if (this.persisting) clearTimeout(this.persisting);
  }
}
