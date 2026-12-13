// Where the person got to, so the app can offer to carry on.
//
// One entry per thing watched: a film, or one episode. It records the item it belongs to as well as the
// episode, because "continue watching" has to reopen the show *and* the right episode — the episode key alone
// cannot be turned back into an item without a search.
//
// The position is written at most every few seconds while playing and once when stopping. A signed stream URL
// is never stored: it expires, and the fact we need is "S1 E6, 8 minutes in", not a dead link.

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
};

const file = (FileSystem.documentDirectory ?? '') + 'watch-progress.json';
// Ten is a rail. More than that and it is a history, which is a different screen.
const MAX_ENTRIES = 20;
// Below this, a play was a glance rather than a watching: it should not appear on the shelf.
const MIN_SECONDS = 20;
// Within this of the end, the thing is finished and does not belong on "continue".
const END_GRACE_SEC = 45;

let memory: WatchEntry[] | null = null;
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function sortByRecent(entries: WatchEntry[]): WatchEntry[] {
  return entries.slice().sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function loadProgress(): Promise<WatchEntry[]> {
  if (memory) return memory;
  try {
    const info = await FileSystem.getInfoAsync(file);
    if (!info.exists) return (memory = []);
    const raw = JSON.parse(await FileSystem.readAsStringAsync(file)) as WatchEntry[];
    memory = Array.isArray(raw) ? sortByRecent(raw.filter((e) => e && e.key && e.itemId)) : [];
    return memory;
  } catch {
    return (memory = []);
  }
}

async function flush(): Promise<void> {
  if (!memory) return;
  try {
    await FileSystem.writeAsStringAsync(file, JSON.stringify(memory.slice(0, MAX_ENTRIES)));
  } catch {
    // Losing a resume point is not worth failing playback for.
  }
}

/**
 * Records a position. The write is debounced: playback reports every second or so, and rewriting a JSON file
 * that often would be a disk write per second for no benefit.
 */
export function noteProgress(entry: Omit<WatchEntry, 'updatedAt'>): void {
  const record: WatchEntry = { ...entry, updatedAt: Date.now() };
  const list = memory ?? [];
  const others = list.filter((e) => e.key !== record.key);

  // A glance is not watching, and a finished thing is not "continue".
  const nearEnd = record.durationSec > 0 && record.positionSec > record.durationSec - END_GRACE_SEC;
  const worthKeeping = record.positionSec >= MIN_SECONDS && !nearEnd;

  memory = worthKeeping ? sortByRecent([record, ...others]).slice(0, MAX_ENTRIES) : sortByRecent(others);
  if (writeTimer) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    void flush();
  }, 4000);
}

/** Writes immediately, for when playback stops and there may be no later chance. */
export async function flushProgress(): Promise<void> {
  if (writeTimer) {
    clearTimeout(writeTimer);
    writeTimer = null;
  }
  await flush();
}

/** What is worth showing on the shelf: anything started and not finished, newest first. */
export async function continueWatching(): Promise<WatchEntry[]> {
  const entries = await loadProgress();
  return entries.filter((e) => e.positionSec >= MIN_SECONDS);
}

export async function forgetProgress(key: string): Promise<void> {
  const list = memory ?? [];
  memory = list.filter((e) => e.key !== key);
  await flush();
}

/** "8 min left" — the only number a continue card needs. */
export function remainingLabel(entry: WatchEntry): string {
  if (!entry.durationSec) return '';
  const left = Math.max(0, Math.round((entry.durationSec - entry.positionSec) / 60));
  return left <= 1 ? 'Less than a minute left' : left + ' min left';
}
