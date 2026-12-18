// The parties this device has joined, so one can be opened again without typing a code.
//
// This is a *saved name*, not a live session. The room itself is as ephemeral as ever — it exists while
// somebody is publishing heartbeats and is gone 18 s after the last one (`room.ts`). What is kept here is
// the three things needed to reopen it: the code (which is also the secret), what was being watched, and
// the card to draw on the shelf.
//
// Expiry changed with this file. A room used to carry a two-hour life set at creation; a *saved* party
// instead lives until a week passes without being used, because a party people return to on Sunday is
// the point. `lastUsedAt` moves on every join and leave; the live session still dies from silence, which
// is why reopening is cheap and needs no server.
//
// Deleting: anyone who has joined may remove it. With no server that is two acts — remove it from this
// device, and publish `bye` so the others' copies go too. A device that was offline when the delete
// happened keeps its copy until its own week runs out; there is nothing to tell it otherwise.

import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

import type { PartyIntent } from './room';
import { PARTY_IDLE_MS } from './sync';

/** A week of not being used is the end of a saved party; defined in `sync.ts`, re-exported here. */
export { PARTY_IDLE_MS };

const FILE = (FileSystem.documentDirectory ?? '') + 'parties.json';
const WEB_KEY = 'bookreader.parties.v1';
const isWeb = Platform.OS === 'web';

export type SavedParty = {
  /** The room's secret. It is the invitation, so it never leaves the device unsealed. */
  code: string;
  /** The show or film, for the card's headline. */
  title: string;
  /** "S1 E6 · Me²" or "Film". */
  subtitle: string;
  poster: string;
  /** What to open when this is resumed. */
  intent: PartyIntent;
  createdAt: number;
  lastUsedAt: number;
};

let memory: SavedParty[] | null = null;

function webStore(): Storage | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

async function readRaw(): Promise<string | null> {
  if (isWeb) {
    try {
      return webStore()?.getItem(WEB_KEY) ?? null;
    } catch {
      return null;
    }
  }
  try {
    const info = await FileSystem.getInfoAsync(FILE);
    if (!info.exists) return null;
    return await FileSystem.readAsStringAsync(FILE);
  } catch {
    return null;
  }
}

async function writeRaw(text: string): Promise<void> {
  if (isWeb) {
    try {
      webStore()?.setItem(WEB_KEY, text);
    } catch {
      // quota or a private window: a missing party card is not worth failing anything for
    }
    return;
  }
  try {
    await FileSystem.writeAsStringAsync(FILE, text);
  } catch {
    // the same, on a phone
  }
}

function isSaved(value: unknown): value is SavedParty {
  const p = value as SavedParty;
  return !!p && typeof p.code === 'string' && !!p.code && !!p.intent && typeof p.lastUsedAt === 'number';
}

/** Newest use first, expired entries dropped. */
function tidy(list: SavedParty[], now: number): SavedParty[] {
  return list
    .filter((p) => isSaved(p) && now - p.lastUsedAt < PARTY_IDLE_MS)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

async function read(now: number): Promise<SavedParty[]> {
  // On the web the read is local and synchronous, so it is always fresh; a second tab that joined a
  // party should show up on this one's shelf without a reload.
  if (memory && !isWeb) return memory;
  const text = await readRaw();
  if (!text) return (memory = []);
  try {
    const raw = JSON.parse(text) as unknown;
    memory = Array.isArray(raw) ? tidy(raw as SavedParty[], now) : [];
  } catch {
    memory = [];
  }
  return memory;
}

/** Writes and hands the list back, so every caller answers with the shelf as it now stands. */
async function write(list: SavedParty[]): Promise<SavedParty[]> {
  memory = list;
  await writeRaw(JSON.stringify(list));
  return list;
}

/** The parties this device knows, newest first, with anything older than a week already gone. */
export async function listSavedParties(now = Date.now()): Promise<SavedParty[]> {
  return (await read(now)).slice();
}

/**
 * Records a party on the shelf, or refreshes the one already there.
 *
 * Used when a party is started or joined: the room answers with the code and the intent, and this keeps
 * them so the next visit needs no invitation.
 */
export async function saveParty(
  party: Omit<SavedParty, 'createdAt' | 'lastUsedAt'> & Partial<Pick<SavedParty, 'createdAt' | 'lastUsedAt'>>,
  now = Date.now(),
): Promise<SavedParty[]> {
  const list = await read(now);
  const existing = list.find((p) => p.code === party.code);
  const entry: SavedParty = {
    code: party.code,
    title: party.title,
    subtitle: party.subtitle,
    poster: party.poster,
    intent: party.intent,
    createdAt: existing?.createdAt ?? party.createdAt ?? now,
    lastUsedAt: party.lastUsedAt ?? now,
  };
  return write(tidy([entry, ...list.filter((p) => p.code !== party.code)], now));
}

/** "Used it again": moves the week's clock forward and keeps the card at the top. */
export async function touchParty(code: string, now = Date.now()): Promise<SavedParty[]> {
  const list = await read(now);
  const found = list.find((p) => p.code === code);
  if (!found) return list;
  return write(tidy([{ ...found, lastUsedAt: now }, ...list.filter((p) => p.code !== code)], now));
}

/** Removes one, here. The caller also says goodbye to the room so other shelves drop it too. */
export async function removeParty(code: string, now = Date.now()): Promise<SavedParty[]> {
  const list = await read(now);
  return write(tidy(list.filter((p) => p.code !== code), now));
}

/** Test seam: the store is module state, and a test must not inherit another test's shelf. */
export function forgetSavedPartiesForTest(): void {
  memory = null;
}
