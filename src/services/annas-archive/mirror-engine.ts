/**
 * MirrorEngine — maintains a rotating list of Anna's Archive (and other) mirrors,
 * health-checks them against Cloudflare, and picks the best live one.
 *
 * Key design points (see plans/annas-archive-plan.md):
 *  - Health check uses GET (not HEAD — HEAD is often blocked by Cloudflare) with a
 *    benign query, so we also learn whether the mirror passes the challenge.
 *  - Cookies are captured per-domain from the WebView and replayed on real requests.
 *  - The list is a seed that grows: user-reported mirrors + a community-updated list.
 *  - Never hardcode a domain in a request path; always route through here.
 */

import { CookieJar } from './cookie-jar';
import type { MirrorEntry } from '@/constants/mirrors';

export interface MirrorState {
  name: string;
  url: string;
  type: string;
  priority: number;
  healthy: boolean;
  passesChallenge: boolean;
  lastSuccessAt: number;
  lastChecked: number;
  responseTimeMs: number;
  lastError?: string;
}

export interface MirrorEngineConfig {
  /** Max response time for a mirror to be considered healthy. */
  maxResponseTimeMs: number;
  /** Max time for a single health-check request. */
  requestTimeoutMs: number;
  /** Max retries per health check. */
  maxRetries: number;
  /** Delay between retries. */
  retryDelayMs: number;
  /** Whether to auto-refresh healthy mirrors periodically. */
  autoRefreshMs?: number;
}

const DEFAULT_CONFIG: MirrorEngineConfig = {
  maxResponseTimeMs: 20_000,
  requestTimeoutMs: 15_000,
  maxRetries: 2,
  retryDelayMs: 1500,
  autoRefreshMs: 60 * 60 * 1000,
};

function stripHost(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
}

function seedFromEntries(entries: MirrorEntry[], type: string): MirrorState[] {
  return entries.map((e, i) => ({
    name: stripHost(e.url),
    url: e.url,
    type,
    priority: e.priority,
    healthy: false,
    passesChallenge: false,
    lastSuccessAt: 0,
    lastChecked: 0,
    responseTimeMs: 0,
  }));
}

/** Detect a Cloudflare challenge page from HTML text. */
export function isChallengePage(html: string): boolean {
  const lower = html.toLowerCase();
  return (
    lower.includes('cdn-cgi/challenge-platform') ||
    lower.includes('checking your browser') ||
    lower.includes('cf-browser-verification') ||
    lower.includes('verify you are human')
  );
}

export class MirrorEngine {
  private mirrors: MirrorState[];
  private config: MirrorEngineConfig;
  private cookieJar: CookieJar;
  private autoRefreshTimer?: ReturnType<typeof setInterval>;
  private onChange?: () => void;

  constructor(
    seeds: MirrorEntry[] = [],
    config: MirrorEngineConfig = DEFAULT_CONFIG,
    cookieJar: CookieJar = new CookieJar(),
    onChange?: () => void,
  ) {
    this.config = config;
    this.cookieJar = cookieJar;
    this.mirrors = seedFromEntries(seeds, 'unknown');
    this.onChange = onChange;
  }

  /** Merge in extra mirrors (user-reported / community list) without dropping seeds. */
  addMirrors(entries: MirrorEntry[]): void {
    for (const e of entries) {
      const existing = this.mirrors.find((m) => m.url.toLowerCase() === e.url.toLowerCase());
      if (existing) {
        existing.priority = Math.min(existing.priority, e.priority);
        continue;
      }
      this.mirrors.push({
        name: stripHost(e.url),
        url: e.url,
        type: e.type ?? 'unknown',
        priority: e.priority ?? 100,
        healthy: false,
        passesChallenge: false,
        lastSuccessAt: 0,
        lastChecked: 0,
        responseTimeMs: 0,
      });
    }
    this.emit();
  }

  remove(url: string): boolean {
    const target = stripHost(url);
    const was = this.mirrors.some((m) => stripHost(m.url) === target);
    this.mirrors = this.mirrors.filter((m) => stripHost(m.url) !== target);
    if (was) this.emit();
    return was;
  }

  getAll(): MirrorState[] {
    return [...this.mirrors];
  }

  getMirrorsByType(type: string): MirrorState[] {
    return this.mirrors.filter((m) => m.type === type);
  }

  statusSummary(): { total: number; healthy: number } {
    return {
      total: this.mirrors.length,
      healthy: this.mirrors.filter((m) => m.healthy).length,
    };
  }

  healthCheckAll(): Promise<MirrorState[]> {
    return Promise.all(this.mirrors.map((m) => this.healthCheck(m)));
  }

  /**
   * Health-check one mirror. Uses GET /search with a benign query so Cloudflare
   * either serves HTML (healthy) or a challenge page (reachable, but flagged).
   */
  async healthCheck(mirror: MirrorState): Promise<MirrorState> {
    const url = `${mirror.url}/search?q=__ping__&display=table`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

    const attempt = async (attemptNum: number): Promise<{ ok: boolean; text: string }> => {
      const headers = {
        'User-Agent': 'Mozilla/5.0 (compatible; BookReader/1.0; +https://example.com)',
        Accept: 'text/html',
      };
      const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { ok: true, text: await res.text() };
    };

    let lastErr: unknown = null;
    for (let attemptNum = 1; attemptNum <= this.config.maxRetries; attemptNum++) {
      try {
        const start = Date.now();
        const { text } = await attempt(attemptNum);
        clearTimeout(timeout);
        mirror.healthy = true;
        mirror.passesChallenge = !isChallengePage(text);
        mirror.lastSuccessAt = Date.now();
        mirror.lastChecked = Date.now();
        mirror.responseTimeMs = Date.now() - start;
        mirror.lastError = undefined;
        return { ...mirror };
      } catch (err) {
        lastErr = err;
        if (attemptNum < this.config.maxRetries) {
          await new Promise((r) => setTimeout(r, this.config.retryDelayMs * attemptNum));
        }
      }
    }
    clearTimeout(timeout);
    mirror.healthy = false;
    mirror.lastError = lastErr instanceof Error ? lastErr.message : String(lastErr);
    return { ...mirror };
  }

  /** Best healthy mirror: recently-successful first, then fastest, then priority. */
  getBestMirror(): MirrorState | null {
    const healthy = this.mirrors.filter((m) => m.healthy);
    if (healthy.length === 0) return null;
    return healthy
      .slice()
      .sort((a, b) => {
        if (a.lastSuccessAt !== b.lastSuccessAt) return b.lastSuccessAt - a.lastSuccessAt;
        if (a.responseTimeMs !== b.responseTimeMs) return a.responseTimeMs - b.responseTimeMs;
        return a.priority - b.priority;
      })[0];
  }

  startAutoRefresh(): void {
    this.stopAutoRefresh();
    if (this.config.autoRefreshMs == null || this.config.autoRefreshMs <= 0) return;
    this.autoRefreshTimer = setInterval(() => {
      void this.refreshAll().then(this.emit);
    }, this.config.autoRefreshMs);
    // RN's setInterval returns a number which has no unref.
    if (typeof this.autoRefreshTimer === 'number') (this.autoRefreshTimer as unknown as { unref?: () => void })?.unref?.();
  }

  stopAutoRefresh(): void {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer);
      this.autoRefreshTimer = undefined;
    }
  }

  private async refreshAll(): Promise<MirrorState[]> {
    // Sequential: don't hammer Cloudflare in parallel.
    const results: MirrorState[] = [];
    for (const m of this.mirrors) results.push(await this.healthCheck(m));
    return results;
  }

  private emit(): void {
    void this.cookieJar;
    this.onChange?.();
  }
}
