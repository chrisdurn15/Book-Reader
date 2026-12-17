// Where the person got to, so the app can offer to carry on.
//
// One entry per thing watched: a film, or one episode. It records the item it belongs to as well as the
// episode, because "continue watching" has to reopen the show *and* the right episode — the episode key alone
// cannot be turned back into an item without a search.
//
// The position is written at most every few seconds while playing and once when stopping. A signed stream URL
// is never stored: it expires, and the fact we need is "S1 E6, 8 minutes in", not a dead link.

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

export type WatchEntry = {
  /** Episode key, or `<itemId>:movie` for a film. */
  key: string;
  itemId: string;
  /** The show or film this belongs to, for the card's headline. */
  title: string;
  /** "S1 E6 · Me²" or "Film". */
  subtitle: string;
  poster: string;
  season: number | null;
  episode: number | null;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
  /**
   * True when this entry means "up next" rather than "part-way through": the episode is finished and the card
   * points at the one after it. A film has nothing after it, so a finished film simply drops off.
   */
  upNext?: boolean;
};

/** The episode to offer once the current one is done. */
export type UpNext = {
  key: string;
  subtitle: string;
  season: number | null;
  episode: number | null;
  durationSec: number;
};

const file = (FileSystem.documentDirectory ?? '') + 'watch-progress.json';

// The web build has no file system, and this is the one place that mattered: the shelf was empty after
// every reload because the write went nowhere. `localStorage` is per-origin, survives a restart, and is
// synchronous — which also lets a tab flush on `pagehide` without waiting for a promise.
const isWeb = Platform.OS === 'web';
const WEB_KEY = 'bookreader.watch-progress.v1';
// Ten is a rail. More than that and it is a history, which is a different screen.
const MAX_ENTRIES = 20;
// Below this, a play was a glance rather than a watching: it should not appear on the shelf.
const MIN_SECONDS = 20;
// Within this of the end, the thing is finished and does not belong on "continue".
const END_GRACE_SEC = 45;

let memory: WatchEntry[] | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

/** The browser's store, or null when it is blocked (private windows throw on write). */
function webStore(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

/** The raw JSON text, from wherever this platform keeps it. */
async function readRaw(): Promise<string | null> {
  if (isWeb) {
    try {
      return webStore()?.getItem(WEB_KEY) ?? null;
    } catch {
      return null;
    }
  }
  try {
    const info = await FileSystem.getInfoAsync(file);
    if (!info.exists) return null;
    return await FileSystem.readAsStringAsync(file);
  } catch {
    return null;
  }
}

async function writeRaw(text: string): Promise<void> {
  if (isWeb) {
    try {
      webStore()?.setItem(WEB_KEY, text);
    } catch {
      // Quota or a private window: losing a resume point is not worth failing playback for.
    }
    return;
  }
  try {
    await FileSystem.writeAsStringAsync(file, text);
  } catch {
    // the same, on a phone
  }
}

/** Debounced: playback reports every second, and a file write per second would buy nothing. */
function scheduleWrite(): void {
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void flush();
  }, 4000);
}

function sortByRecent(entries: WatchEntry[]): WatchEntry[] {
  return entries.slice().sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadProgress(): Promise<WatchEntry[]> {
  // On the web the read is a synchronous local one, so it is always fresh: a second tab that watched
  // something would otherwise be invisible to this one until a reload.
  if (memory && !isWeb) return memory;
  try {
    const text = await readRaw();
    if (!text) return (memory = memory ?? []);
    const raw = JSON.parse(text) as WatchEntry[];
    memory = Array.isArray(raw) ? sortByRecent(raw.filter((e) => e && e.key && e.itemId)) : [];
    return memory;
  } catch {
    return (memory = memory ?? []);
  }
}

async function flush(): Promise<void> {
  if (!memory) return;
  await writeRaw(JSON.stringify(memory.slice(0, MAX_ENTRIES)));
}

/**
 * Records a position. The write is debounced: playback reports every second or so, and rewriting a JSON file
 * that often would be a disk write per second for no benefit.
 */
export function noteProgress(entry: Omit<WatchEntry, 'updatedAt'>, next?: UpNext | null): void {
  const record: WatchEntry = { ...entry, updatedAt: Date.now() };
  const list = memory ?? [];
  const others = list.filter((e) => e.key !== record.key);

  // A glance is not watching.
  const nearEnd = record.durationSec > 0 && record.positionSec > record.durationSec - END_GRACE_SEC;

  if (nearEnd) {
    // Finished. A show hands over to the episode after it; a film, or the last episode of a show, just ends.
    if (next) {
      const advance: WatchEntry = {
        ...record,
        key: next.key,
        subtitle: next.subtitle,
        season: next.season,
        episode: next.episode,
        positionSec: 0,
        durationSec: next.durationSec || record.durationSec,
        upNext: true,
        updatedAt: Date.now(),
      };
      memory = sortByRecent([advance, ...others.filter((e) => e.key !== next.key)]).slice(0, MAX_ENTRIES);
    } else {
      memory = sortByRecent(others);
    }
    scheduleWrite();
    return;
  }

  const worthKeeping = record.positionSec >= MIN_SECONDS;
  memory = worthKeeping ? sortByRecent([record, ...others]).slice(0, MAX_ENTRIES) : sortByRecent(others);
  scheduleWrite();
}

// A tab that is closed or hidden can never run the 4 s debounce, and on the web this is the common way
// to leave: flush the moment the page goes away. The write is synchronous there, so it completes.
if (isWeb) {
  try {
    globalThis.addEventListener?.('pagehide', () => {
      void flushProgress();
    });
    globalThis.addEventListener?.('visibilitychange', () => {
      if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === 'hidden') {
        void flushProgress();
      }
    });
  } catch {
    // no document, no listeners
  }
}

/** Writes immediately, for when playback stops and there may be no later chance. */
export async function flushProgress(): Promise<void> {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  await flush();
}

/**
 * What is worth showing on the shelf: one card per thing, newest first.
 *
 * **One card per show, not one per episode.** Half-watching three episodes of the same series used to fill the shelf
 * with three nearly identical posters, which reads as a bug and pushes everything else off. The most recently watched
 * episode stands for the show — `loadProgress` already sorts newest first, so the first entry seen for an item is the
 * one to keep.
 *
 * The dedupe lives here and not in `loadProgress`, because the per-episode entries are still needed: opening an
 * episode has to find *its* resume position, and only the shelf wants the show-level view.
 */
export async function continueWatching(): Promise<WatchEntry[]> {
  const entries = await loadProgress();
  const worth = entries.filter((e) => e.upNext || e.positionSec >= MIN_SECONDS);
  const seen = new Set<string>();
  const oneEach: WatchEntry[] = [];
  for (const entry of worth) {
    if (seen.has(entry.itemId)) continue;
    seen.add(entry.itemId);
    oneEach.push(entry);
  }
  return oneEach;
}

export async function forgetProgress(key: string): Promise<void> {
  const list = memory ?? [];
  memory = list.filter((e) => e.key !== key);
  await flush();
}

/** "8 min left" — the only number a continue card needs. */
export function remainingLabel(entry: WatchEntry): string {
  if (entry.upNext) return 'Up next';
  if (!entry.durationSec) return '';
  const left = Math.max(0, Math.round((entry.durationSec - entry.positionSec) / 60));
  return left <= 1 ? 'Less than a minute left' : left + ' min left';
}

/** The bar's share, and nothing at all for an "up next" card, which has not been started. */
export function progressShare(entry: WatchEntry): number {
  if (entry.upNext || entry.durationSec <= 0) return 0;
  return Math.min(99, Math.round((entry.positionSec / entry.durationSec) * 100));
}
