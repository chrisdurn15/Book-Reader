// The policy half of the rotating provider layer: failure classes, quarantine, ordering.
//
// Pure functions over plain data, with no imports, so the rules can be exercised under node — the
// registry in `sources.ts` is the wiring around them. The classes and their quarantine windows come from
// SOURCE-ROTATION.md §2, where each rule exists because the obvious version misbehaved.

export type FailureClass =
  | 'route-dead'
  | 'server-error'
  | 'transient'
  | 'definitive-4xx'
  | 'cf-challenge'
  | 'attestation'
  | 'geo-refused';

export type Health = {
  // Consecutive failures, and the titles they happened on, for the distinct-title rule.
  streak: number;
  titles: string[];
  quarantineUntil: number;
  lastClass: FailureClass | null;
  // How many times this provider has resolved anything. A count, not a timestamp: "0" is the unambiguous
  // "never", where a timestamp of 0 is indistinguishable from an epoch-time success.
  ok: number;
  lastOkAt: number;
  resolveMs: number;
};

export function emptyHealth(): Health {
  return { streak: 0, titles: [], quarantineUntil: 0, lastClass: null, ok: 0, lastOkAt: 0, resolveMs: 0 };
}

const QUARANTINE_MS: Record<FailureClass, number> = {
  'route-dead': 24 * 60 * 60 * 1000,
  'server-error': 60 * 60 * 1000,
  'definitive-4xx': 60 * 60 * 1000,
  'cf-challenge': 60 * 60 * 1000,
  attestation: 6 * 60 * 60 * 1000,
  'geo-refused': 6 * 60 * 60 * 1000,
  // The original design keeps transient in memory only; a short cooldown does the same job in one process.
  transient: 30 * 1000,
};

/** Which class a failure belongs to. Anything unrecognised is transient — never "dead". */
export function classifyFailure(message: string, httpStatus?: number): FailureClass {
  const text = String(message ?? '').toLowerCase();
  if (httpStatus === 404 || httpStatus === 410 || /\b(404|410)\b/.test(text)) return 'route-dead';
  if (/attest|turnstile|captcha/.test(text)) return 'attestation';
  if (/just a moment|challenge-platform|checking your browser/.test(text)) return 'cf-challenge';
  if (/not available in|geo|region/.test(text)) return 'geo-refused';
  if (httpStatus && httpStatus >= 500) return 'server-error';
  // Every 4xx is definitive, 429 included: that exception was tried once and live testing disproved it.
  if ((httpStatus && httpStatus >= 400) || /\b4\d\d\b/.test(text)) return 'definitive-4xx';
  return 'transient';
}

/**
 * Records a failure. `server-error` only quarantines after two distinct titles or three in a row on one —
 * normal viewing stays on one title, so the distinct-title rule alone never fires.
 */
export function withFailure(health: Health, failure: FailureClass, titleKey: string, now = Date.now()): Health {
  const titles = titleKey && !health.titles.includes(titleKey) ? [...health.titles, titleKey] : health.titles;
  const streak = health.streak + 1;
  const qualifies =
    failure === 'server-error'
      ? titles.length >= 2 || streak >= 3
      : failure === 'transient'
        ? false
        : true;
  const window = QUARANTINE_MS[failure] ?? QUARANTINE_MS.transient;
  return {
    ...health,
    streak,
    titles,
    lastClass: failure,
    quarantineUntil: qualifies ? Math.max(health.quarantineUntil, now + window) : health.quarantineUntil,
  };
}

/** A success clears the streak, as their note insists. */
export function withSuccess(health: Health, resolveMs: number, now = Date.now()): Health {
  return {
    streak: 0,
    titles: [],
    quarantineUntil: 0,
    lastClass: null,
    ok: health.ok + 1,
    lastOkAt: now,
    resolveMs: health.resolveMs ? Math.round((health.resolveMs + resolveMs) / 2) : resolveMs,
  };
}

export function isQuarantined(health: Health, now = Date.now()): boolean {
  return health.quarantineUntil > now;
}

/** 0 healthy, 1 unknown, 2 quarantined: no data is not evidence of being broken. */
export function healthRank(health: Health, now = Date.now()): number {
  if (isQuarantined(health, now)) return 2;
  return health.ok > 0 ? 0 : 1;
}

/**
 * Order: healthy (by configured priority) → unknown → quarantined. Configured priority is authoritative
 * and kept on ties; latency is the last tiebreak. Explicitly not a speed sort — predictable is the point.
 */
export function orderProviders<T extends { id: string; priority: number }>(
  providers: T[],
  healthOf: (id: string) => Health,
  now = Date.now(),
): T[] {
  return providers
    .map((provider, index) => ({ provider, index }))
    .sort((a, b) => {
      const ha = healthOf(a.provider.id);
      const hb = healthOf(b.provider.id);
      const rankDiff = healthRank(ha, now) - healthRank(hb, now);
      if (rankDiff !== 0) return rankDiff;
      if (a.provider.priority !== b.provider.priority) return a.provider.priority - b.provider.priority;
      return ha.resolveMs - hb.resolveMs || a.index - b.index;
    })
    .map((entry) => entry.provider);
}
