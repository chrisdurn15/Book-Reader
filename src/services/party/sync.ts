// The watch party's arithmetic, with nothing device-specific in it.
//
// WATCH-PARTY-INVITES.md splits the feature in two: a way to get somebody into the same place (§3), and a sync
// loop (§4.2). Both are pure functions over plain data, which is why this file has no imports and why it is
// the part that can be tested without a phone. The transport (a broker) is not here: P0 needs no network at
// all — a link carries the room, the title and the timestamp.

// ---------------------------------------------------------------------------------------------
// Room codes

// No I, L, O or 0/1: a code gets read aloud and typed by hand, and those are the characters that fail.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_GROUPS = 3;
const GROUP_LEN = 4;

/**
 * A room secret: three groups of four. Twelve characters of this alphabet is ~59 bits, which is unguessable
 * while still being something a person can read out loud.
 *
 * Note what this is not: `Math.random` is not a cryptographic source. That is acceptable here because in P0
 * the secret travels only inside the invitation, and in P1 it is a *topic name*, not a credential to a service
 * that holds anything worth stealing — but if a party ever carries something private, this becomes
 * `expo-crypto`'s `getRandomBytes`.
 */
export function createSecret(random: () => number = Math.random): string {
  const groups: string[] = [];
  for (let g = 0; g < CODE_GROUPS; g++) {
    let group = '';
    for (let i = 0; i < GROUP_LEN; i++) {
      group += ALPHABET[Math.floor(random() * ALPHABET.length) % ALPHABET.length];
    }
    groups.push(group);
  }
  return groups.join('-');
}

/**
 * "amber7q2-kk3p" and "AMBE-R7Q2-KK3P" are the same room; the dashes are for reading, not for matching.
 *
 * Note what this deliberately does **not** do: shorten the input to the first twelve characters. That was the
 * obvious way to "clean" a code, and it is a trap — a thirteen-character code then becomes a *different, valid*
 * code, so a misread character silently drops a person into the wrong room, where they sit waiting for somebody
 * who is in the other one. Too long is refused instead (`isWellFormedCode`), which is a message a person can act
 * on.
 */
export function normaliseCode(input: string): string {
  const clean = String(input ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const groups: string[] = [];
  for (let i = 0; i < clean.length; i += GROUP_LEN) groups.push(clean.slice(i, i + GROUP_LEN));
  return groups.join('-');
}

export function isWellFormedCode(input: string): boolean {
  const code = normaliseCode(input);
  return code.replace(/-/g, '').length === CODE_GROUPS * GROUP_LEN;
}

/** Three words, for two people who can talk but cannot send each other anything (§3c). */
export function passphraseRoom(words: string): string {
  return String(words ?? '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '-')
    .replace(/^-|-$/g, '');
}

// ---------------------------------------------------------------------------------------------
// The invitation

/** A short id for one participant: six characters, so "who is in the room" reads as names, not as hashes. */
export function createParticipantId(random: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < 6; i++) out += ALPHABET[Math.floor(random() * ALPHABET.length) % ALPHABET.length];
  return out;
}

export type PartyInvite = {
  code: string;
  /** The item to open, in this app's own id space. Empty when the invitation is a bare code. */
  itemId: string;
  season: number | null;
  episode: number | null;
  /** Where the sender was, in seconds. */
  positionSec: number;
  /** Sent when the party was created, so a stale link can say how stale it is. */
  sentAt: number;
  /** Whether the sender's player was running, so a guest does not auto-play into a paused room. */
  playing: boolean;
};

const SCHEME = 'bookreader://party';

/** The link carries everything a guest needs, so they never have to search or be told what is playing. */
export function partyLink(invite: PartyInvite): string {
  const query = [
    'i=' + encodeURIComponent(invite.itemId),
    invite.season != null ? 's=' + invite.season : '',
    invite.episode != null ? 'e=' + invite.episode : '',
    't=' + Math.max(0, Math.round(invite.positionSec)),
    'at=' + invite.sentAt,
    invite.playing ? 'p=1' : '',
  ]
    .filter(Boolean)
    .join('&');
  return SCHEME + '/' + invite.code + '?' + query;
}

/**
 * The message that is actually shared: the code readable, the link as the bonus, per §3a.
 *
 * The code comes first and is called out as usable on its own, because it is the only half that survives a
 * platform which will not open a custom scheme — which is exactly Windows talking to an iPhone, where the link
 * arrives as inert text.
 */
export function shareMessage(invite: PartyInvite, title?: string): string {
  const what = title ? title : 'something';
  return [
    'Watch ' + what + ' with me on Book Reader',
    '',
    'Code: ' + invite.code,
    'Tap the link, or type that code under Watch together.',
    '',
    partyLink(invite),
  ].join('\n');
}

/**
 * The shortest invitation: the room and nothing else.
 *
 * This is what a QR code carries. Deliberately not the full invite with an item and a timestamp — a QR sits on a screen
 * next to a ticking playhead, so it would otherwise be regenerated every time the position changed, and the room's own
 * state answers "what are we watching, and where" the moment the guest joins: fresher than any timestamp baked into an
 * image.
 */
export function partyCodeLink(code: string): string {
  return SCHEME + '/' + normaliseCode(code);
}

/** Accepts a full link, a bare code, or nothing useful — returns null rather than throwing. */
export function parseInvite(input: string | Record<string, unknown>): PartyInvite | null {
  let code = '';
  let query = '';

  if (typeof input === 'string') {
    const url = input.trim();
    const match = /party\/([A-Za-z0-9-]+)(?:\?(.*))?$/.exec(url);
    if (!match) {
      // Not a link at all — it may still be the code somebody read out loud or pasted. That case used to be
      // refused, which made the "Code:" line in the share message decoration; the room's live state carries
      // the intent, so a code alone is a complete invitation once a broker is involved.
      if (!isWellFormedCode(url)) return null;
      code = normaliseCode(url);
    } else {
      code = normaliseCode(match[1]);
      query = match[2] ?? '';
    }
  } else {
    code = normaliseCode(String(input.code ?? ''));
    query = Object.entries(input)
      .filter(([k]) => k !== 'code')
      .map(([k, v]) => k + '=' + encodeURIComponent(String(v ?? '')))
      .join('&');
  }

  if (!isWellFormedCode(code)) return null;
  const params = new URLSearchParams(query);
  // An empty item id is a legitimate invitation: "join this room, it will tell you what to play". A link that
  // carries one still lands the guest before the first state message arrives (§3b.1, the third thing a link
  // carries).
  const itemId = params.get('i') ?? '';
  const season = params.get('s');
  const episode = params.get('e');
  return {
    code,
    itemId,
    season: season != null ? Number(season) : null,
    episode: episode != null ? Number(episode) : null,
    positionSec: Number(params.get('t') ?? 0) || 0,
    sentAt: Number(params.get('at') ?? 0) || Date.now(),
    playing: params.get('p') === '1',
  };
}

// ---------------------------------------------------------------------------------------------
// Sync (§4.2): an error that is bounded and does not grow with distance

export type PingSamples = { t0: number; t1: number; t2: number; t3: number };

/**
 * NTP's arithmetic over the relay: the measured offset between two clocks, and the part of the round trip
 * that was network rather than clock. The only irreducible error is half the path asymmetry plus jitter.
 */
export function clockOffset({ t0, t1, t2, t3 }: PingSamples): { offset: number; rtt: number } {
  return {
    offset: (t1 - t0 + (t2 - t3)) / 2,
    rtt: t3 - t0 - (t2 - t1),
  };
}

export type PartyState = {
  position: number;
  playing: boolean;
  /** The sender's clock at the moment described. Never "now". */
  at: number;
};

/**
 * Where the playhead should be, here and now. A message is a statement with a timestamp, not an instruction:
 * the time it spent in flight is added back, so distance shifts *when* we learn it, not *where* it points.
 */
export function targetPosition(state: PartyState, now: number, offset: number): number {
  if (!state.playing) return state.position;
  const elapsed = (now - (state.at + offset)) / 1000;
  return state.position + Math.max(0, elapsed);
}

export type DriftAction =
  | { kind: 'ignore' }
  | { kind: 'rate'; rate: number }
  | { kind: 'seek'; to: number };

/**
 * Correction by amount, not by seeking.
 *
 * A seek lands on the nearest keyframe or segment boundary, which is the real source of error and is measured
 * in seconds — so seeking for a small gap would make things worse. Below 300 ms nothing; 0.3–1.5 s is a rate
 * nudge that closes the gap without a second visible hitch; only past 1.5 s is a seek worth the hitch.
 */
export function driftAction(current: number, target: number): DriftAction {
  const delta = target - current;
  const gap = Math.abs(delta);
  if (gap < 0.3) return { kind: 'ignore' };
  if (gap < 1.5) return { kind: 'rate', rate: delta > 0 ? 1.02 : 0.98 };
  return { kind: 'seek', to: target };
}

/** True when the two are close enough to call it "in sync" for the indicator the UI shows. */
export function inSync(current: number, target: number): boolean {
  return Math.abs(target - current) < 0.3;
}

// ---------------------------------------------------------------------------------------------
// Rooms (§4.1): no owner, the last one out closes it, and two hours caps it

export const ROOM_LIFETIME_MS = 2 * 60 * 60 * 1000;
/**
 * How long a saved party survives without being used (§13.1). The room's own expiry is this now instead of
 * the two hours: a party is not cut off mid-film, and it is not a permanent invitation either — a week with
 * nobody using it ends it.
 */
export const PARTY_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
/** Silence for this long and there is nobody left to be in a room with. */
export const PRESENCE_TIMEOUT_MS = 18 * 1000;

export function roomExpiresAt(createdAt: number): number {
  return createdAt + ROOM_LIFETIME_MS;
}

export function roomIsClosed(lastHeardAt: number, expiresAt: number, now: number): boolean {
  return now >= expiresAt || now - lastHeardAt > PRESENCE_TIMEOUT_MS;
}

/** Any participant can extend once, and only in the five minutes before the cap (§4.1). */
export function canExtend(expiresAt: number, alreadyExtended: boolean, now: number): boolean {
  return !alreadyExtended && expiresAt - now <= 5 * 60 * 1000 && now < expiresAt;
}
