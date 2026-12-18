// The room: a topic, a shared state, and no owner.
//
// WATCH-PARTY-INVITES.md §4.1 is the whole shape of this file. There is no creator role — the room is a secret
// and a shared state, and whoever is in it is equal. Three rules follow, and they are the three this class
// implements rather than documents:
//
//   1. **No owner, no close button.** Anyone with the code can publish; control is shared, and `seq` decides
//      between two presses rather than a role deciding between two people.
//   2. **Last person out closes it.** Leaving publishes `bye`; the roster is whoever was heard from in the last
//      18 s (`PRESENCE_TIMEOUT_MS`). When nobody publishes, the room *is* closed — there is no server holding it
//      open, and nothing to shut down.
//   3. **A week without being used, and anyone who joined may delete it** (§13.1). The two-hour cap was a
//      guarantee that an invitation was not permanent; the saved party's week of inactivity is that guarantee
//      now, without cutting a film off at the two-hour mark. Deleting publishes `close`, which every listener
//      honours — there is no owner to ask.
//
// What is *not* here is the arithmetic: offset, target and the drift decision are `sync.ts`, pure and tested. This
// file is the part that needs a network and a timer.

import {
  PARTY_IDLE_MS,
  PRESENCE_TIMEOUT_MS,
  clockOffset,
  createParticipantId,
  normaliseCode,
  targetPosition,
} from './sync';
import { sha256Hex } from './sha256';
import { PartyTransport, brokerName, type TransportStatus } from './transport';

// ---------------------------------------------------------------------------------------------
// What a party is *about*, and what it is doing

/**
 * The intent: which thing is playing, in this app's own id space.
 *
 * `WATCH-PARTY.md` §2 measured that both sides get the same file and still ruled "sync the intent, never the
 * URL" — a signed URL dies within the hour (`SOURCE-TRACE.md`), the CDN host varies by resolution, and each
 * person should watch the quality their own connection can hold. An item id and two episode numbers is therefore
 * the entire question "what are we watching", and each client resolves its own stream from it exactly as it does
 * when a person taps an episode.
 */
export type PartyIntent = {
  itemId: string;
  season: number | null;
  episode: number | null;
};

export type PartyStatus = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'down' | 'ended';

export type RemoteState = {
  intent: PartyIntent;
  position: number;
  playing: boolean;
  /** The sender's clock when this state was true. Never "now" (§4.2). */
  at: number;
  seq: number;
  actor: string;
  /** Sender's clock minus ours, in ms; 0 until a ping/pong round has landed for that sender. */
  offset: number;
  /** True the first time this peer hears any state, which is when a late joiner has something to open. */
  first: boolean;
  /** The playing thing changed: a different item, or the next episode. */
  intentChanged: boolean;
  expiresAt: number;
};

export type RoomHandlers = {
  onStatus?: (status: PartyStatus, detail: string) => void;
  onRemoteState?: (state: RemoteState) => void;
  onRoster?: (ids: string[]) => void;
  /** Something worth saying out loud. */
  onNotice?: (text: string) => void;
  /** The room expired (a week of inactivity). */
  onEnded?: (reason: string) => void;
  /** Somebody who had joined deleted the party: forget it here too. */
  onClosed?: (from: string) => void;
};

/** What the room reads from the player when it needs the current position (heartbeats, a local action). */
export type PlaybackReader = () => { position: number; playing: boolean };

type WireState = {
  t: 'state';
  v: 1;
  id: string;
  intent: PartyIntent;
  position: number;
  playing: boolean;
  at: number;
  seq: number;
  /** Logical clock: the nth deliberate act in the room. Heartbeats repeat it rather than advancing it. */
  l: number;
  expiresAt: number;
};

/**
 * The topic is derived, not the code.
 *
 * §7.1: `bookreader/party/v1/<sha256(secret)[:16]>`. The broker sees an opaque string, so the code never crosses
 * the wire and a topic scan cannot enumerate rooms by guessing short names. Sixteen hex characters of SHA-256 is
 * 64 bits — enough that two different codes never collide, and the secrecy comes from the code being unguessable
 * in the first place (~59 bits, `sync.ts`).
 */
export function topicFor(code: string): string {
  return 'bookreader/party/v1/' + sha256Hex(normaliseCode(code)).slice(0, 16);
}

/** Two seconds, per §4: fast enough that a pause feels shared, slow enough for a phone's radio. */
const HEARTBEAT_MS = 2000;
/** Nobody has published for this long and the room's actor is gone: someone has to pick the state back up. */
const TAKEOVER_SILENCE_MS = 6500;
/** Presence, roster and expiry are checked at this cadence. */
const TICK_MS = 1000;
/** Offsets are re-estimated on this cadence, because phone clocks drift (§4.2). */
const OFFSET_REFRESH_MS = 30_000;
/** The one-shot extension is offered in the five minutes before the cap (§4.1). */
const EXTEND_WINDOW_MS = 5 * 60 * 1000;

function readIntent(value: unknown): PartyIntent | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.itemId !== 'string' || !raw.itemId) return null;
  const season = typeof raw.season === 'number' && Number.isFinite(raw.season) ? raw.season : null;
  const episode = typeof raw.episode === 'number' && Number.isFinite(raw.episode) ? raw.episode : null;
  return { itemId: raw.itemId, season, episode };
}

function sameIntent(a: PartyIntent | null, b: PartyIntent): boolean {
  if (!a) return false;
  return a.itemId === b.itemId && a.season === b.season && a.episode === b.episode;
}

const num = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;

export class PartyRoom {
  readonly id: string;
  readonly code: string;
  readonly topic: string;
  private transport: PartyTransport;
  private handlers: RoomHandlers;
  private read: PlaybackReader;

  private mySeq = 0;
  /** The newest seq applied per sender. This is what keeps out-of-order delivery from jumping backwards. */
  private lastSeq = new Map<string, number>();
  /** Measured per peer, best round trip wins: half the path asymmetry is the irreducible error (§4.2). */
  private offsets = new Map<string, { offset: number; rtt: number }>();
  private seen = new Map<string, number>();

  private state: WireState | null = null;
  private stateAtLocal = 0;
  private actor = '';
  private startedAt = 0;
  private expiresAt: number;
  private extended = false;
  private heardAnyState = false;
  private status: PartyStatus = 'idle';
  private brokerLabel = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticks = 0;
  /** When the last offset round went out, in local time. 0 until the link is up. */
  private lastPingAt = 0;
  /**
   * A logical clock over *deliberate acts*, not over messages.
   *
   * Two devices cannot order events by wall clock, and `seq` cannot do it either because it counts per sender — which
   * is exactly how the party used to start itself again: the follower pressed pause, and the leader's heartbeat from a
   * moment earlier (carrying "playing: true", and perfectly fresh by `seq`) arrived just afterwards and undid it.
   *
   * A Lamport counter fixes it. Only a real action increments it; a heartbeat repeats the current value. A state whose
   * counter is lower than ours was decided before our last action, so it is history and is dropped. Equal counters mean
   * two devices acted at the same logical instant, and the higher participant id wins, consistently on both sides.
   */
  private lamport = 0;
  private seed: { intent: PartyIntent; position: number; playing: boolean } | null = null;
  private stopped = false;

  constructor(code: string, read: PlaybackReader, handlers: RoomHandlers) {
    this.id = createParticipantId();
    this.code = normaliseCode(code);
    this.topic = topicFor(this.code);
    this.read = read;
    this.handlers = handlers;
    // The room's life is a week of inactivity now, not two hours from creation (§13.1).
    this.expiresAt = Date.now() + PARTY_IDLE_MS;
    this.transport = new PartyTransport(this.topic, this.id, {
      onStatus: (s, detail) => this.onTransport(s, detail),
      onMessage: (payload) => this.handle(payload),
    });
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle

  /**
   * Connect, and park the initial state.
   *
   * A host passes the intent it is already playing; a guest passes nothing and learns it from the first `state`
   * message — which is why a bare code is a complete invitation now that there is a broker to ask.
   */
  start(seed?: { intent: PartyIntent; position: number; playing: boolean }): void {
    if (this.startedAt) return;
    this.seed = seed ?? null;
    this.startedAt = Date.now();
    this.transport.start();
    this.timer = setInterval(() => this.onTick(), TICK_MS);
  }

  leave(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    // `bye` is a courtesy: presence already ends after 18 s of silence, so a lost one costs nothing.
    this.transport.publish(JSON.stringify({ t: 'bye', v: 1, id: this.id }));
    this.transport.stop();
    this.setStatus('idle', '');
  }

  // -------------------------------------------------------------------------------------------
  // What the room tells the screen

  get statusNow(): PartyStatus {
    return this.status;
  }

  get relay(): string {
    return this.brokerLabel;
  }

  get expiresAtMs(): number {
    return this.expiresAt;
  }

  get canExtend(): boolean {
    const left = this.expiresAt - Date.now();
    return !this.extended && left > 0 && left <= EXTEND_WINDOW_MS;
  }

  /** Everyone heard from in the last 18 s, plus us. Nobody owns this list, so nothing can leak it. */
  peers(): string[] {
    const now = Date.now();
    const out = [this.id];
    for (const [id, at] of this.seen) {
      if (now - at <= PRESENCE_TIMEOUT_MS && id !== this.id) out.push(id);
    }
    return out.sort();
  }

  /**
   * Where the playhead should be here and now, and how far off it is.
   *
   * The offset is the *state author's* clock, not some generic one: two phones can disagree by seconds, and the
   * timestamp in the message is meaningless without the clock it was written on (§4.2).
   */
  target(): { position: number; playing: boolean; behind: number; actor: string } | null {
    if (!this.state) return null;
    const aim = targetPosition(
      { position: this.state.position, playing: this.state.playing, at: this.state.at },
      Date.now(),
      this.offsetFor(this.state.id),
    );
    const here = this.read().position;
    return { position: aim, playing: this.state.playing, behind: Math.abs(aim - here), actor: this.actor };
  }

  offsetFor(actor: string): number {
    return this.offsets.get(actor)?.offset ?? 0;
  }

  // -------------------------------------------------------------------------------------------
  // Publishing

  /**
   * Somebody here pressed something. Play, pause and seek all arrive through this one door, which is the decision
   * in §4 ("control is shared") made operational: a local action becomes the room's state and everyone follows it.
   */
  publishLocal(read?: { position: number; playing: boolean }): void {
    if (!this.currentIntent()) return;
    const current = read ?? this.read();
    this.publishState(current.position, current.playing);
  }

  /** The episode changed: a new intent, position 0, and the room follows. */
  publishIntent(intent: PartyIntent): void {
    const seq = ++this.mySeq;
    const at = Date.now();
    this.lamport += 1;
    this.transport.publish(
      JSON.stringify({ t: 'intent', v: 1, id: this.id, intent, at, seq, l: this.lamport, expiresAt: this.expiresAt }),
    );
    this.state = {
      t: 'state',
      v: 1,
      id: this.id,
      intent,
      position: 0,
      playing: true,
      at,
      seq,
      l: this.lamport,
      expiresAt: this.expiresAt,
    };
    this.stateAtLocal = at;
    this.actor = this.id;
    this.lastSeq.set(this.id, seq);
  }

  extend(): void {
    if (!this.canExtend) return;
    this.extended = true;
    this.expiresAt = Date.now() + PARTY_IDLE_MS;
    this.transport.publish(JSON.stringify({ t: 'extend', v: 1, id: this.id, expiresAt: this.expiresAt }));
    this.handlers.onNotice?.('Party extended');
  }

  /**
   * Delete the party: anyone who has joined may do it, because there is no owner.
   *
   * The close goes out at once and the room is left shortly after, so the socket does not close under the
   * message that is still leaving. Everyone who hears it drops their saved copy as well.
   */
  closeParty(): void {
    if (this.stopped) return;
    this.transport.publish(JSON.stringify({ t: 'close', v: 1, id: this.id }));
    setTimeout(() => this.leave(), 250);
  }

  private currentIntent(): PartyIntent | null {
    return this.state?.intent ?? this.seed?.intent ?? null;
  }

  /** True when this device is the one the room is following, so the drift loop must not correct itself. */
  get isActor(): boolean {
    return this.actor === this.id;
  }

  get actorId(): string {
    return this.actor;
  }

  /** What the room believes is playing, so a screen can tell "I advanced it" from "the room advanced it". */
  get intentNow(): PartyIntent | null {
    return this.currentIntent();
  }

  /**
   * The room's logical time: how many deliberate acts it has seen.
   *
   * Exposed so a caller can demand that time has **moved on** before it acts on the state. A heartbeat repeats this
   * value instead of advancing it, so "the clock is past the point where playback stopped" means exactly "somebody has
   * pressed play since the pause" — which is the only condition under which a paused room may start again.
   */
  get actionClock(): number {
    return this.lamport;
  }

  /**
   * `countsAsAction` is the difference between "somebody here did something" and "this is the two-second heartbeat".
   *
   * Both carry the full state, so a late joiner can learn everything from either. Only the first advances the logical
   * clock, which is what lets a follower's pause outrank a leader's heartbeat that was already in flight.
   */
  private publishState(position: number, playing: boolean, countsAsAction = true): void {
    const intent = this.currentIntent();
    if (!intent) return;
    const seq = ++this.mySeq;
    const at = Date.now();
    if (countsAsAction) this.lamport += 1;
    const state: WireState = {
      t: 'state',
      v: 1,
      id: this.id,
      intent,
      position: Math.max(0, position),
      playing,
      at,
      seq,
      l: this.lamport,
      expiresAt: this.expiresAt,
    };
    this.transport.publish(JSON.stringify(state));
    this.state = state;
    this.stateAtLocal = at;
    this.actor = this.id;
    this.lastSeq.set(this.id, seq);
  }

  // -------------------------------------------------------------------------------------------
  // The clock: offset measured per peer, re-estimated every 30 s

  private ping(sample: number): void {
    if (this.stopped || sample >= 3) return;
    this.transport.publish(
      JSON.stringify({ t: 'ping', v: 1, id: this.id, to: '*', t0: Date.now() }),
    );
    // Three rounds, 300 ms apart: one sample can be ruined by a single slow packet, and taking the lowest round
    // trip is the same protection against jitter as a median with less bookkeeping (§4.2).
    if (sample < 2) setTimeout(() => this.ping(sample + 1), 300);
  }

  // -------------------------------------------------------------------------------------------
  // Receiving

  private handle(raw: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      // A public broker carries everyone's traffic; anything that is not our JSON is simply not ours.
      return;
    }
    if (!message || typeof message !== 'object') return;

    const from = typeof message.id === 'string' ? message.id : '';
    if (!from || from === this.id) return;
    this.seen.set(from, Date.now());

    switch (message.t) {
      case 'hello': {
        // A late joiner needs the full state, and it is one message (§4.8). Everyone who has one answers, after a
        // jitter so a room of eight does not publish eight identical states in the same millisecond.
        const state = this.state;
        if (!state) return;
        setTimeout(() => {
          if (!this.stopped) this.transport.publish(JSON.stringify(state));
        }, 60 + Math.floor(Math.random() * 240));
        return;
      }

      case 'state': {
        const intent = readIntent(message.intent);
        if (!intent) return;
        const seq = num(message.seq);
        // Order the two checks deliberately: the logical clock first, the per-sender sequence second. A message this
        // device refuses as history must not consume the sender's sequence number, or that sender's next message
        // could be dropped as "out of order" for a reason that has nothing to do with order.
        if (!this.outranksLocal(message.l, from)) return;
        if (!this.accept(from, seq)) return;
        this.applyState({
          t: 'state',
          v: 1,
          id: from,
          intent,
          position: Math.max(0, num(message.position)),
          playing: message.playing === true,
          at: num(message.at, Date.now()),
          seq,
          l: this.lamport,
          expiresAt: num(message.expiresAt, this.expiresAt),
        });
        return;
      }

      case 'intent': {
        const intent = readIntent(message.intent);
        if (!intent) return;
        const seq = num(message.seq);
        if (!this.outranksLocal(message.l, from)) return;
        if (!this.accept(from, seq)) return;
        this.applyState({
          t: 'state',
          v: 1,
          id: from,
          intent,
          position: 0,
          playing: true,
          at: num(message.at, Date.now()),
          seq,
          l: this.lamport,
          expiresAt: num(message.expiresAt, this.expiresAt),
        });
        return;
      }

      case 'ping': {
        // Answer every ping that is not addressed to somebody else. Two timestamps from this clock make the round
        // trip separable from the clock difference (`clockOffset`).
        const to = typeof message.to === 'string' ? message.to : '*';
        if (to !== '*' && to !== this.id) return;
        const received = Date.now();
        this.transport.publish(
          JSON.stringify({ t: 'pong', v: 1, id: this.id, to: from, t0: num(message.t0), t1: received, t2: Date.now() }),
        );
        return;
      }

      case 'pong': {
        if (message.to !== this.id) return;
        const t0 = num(message.t0);
        const t1 = num(message.t1);
        const t2 = num(message.t2);
        if (!t0 || !t1 || !t2) return;
        const sample = clockOffset({ t0, t1, t2, t3: Date.now() });
        const best = this.offsets.get(from);
        // Keep the least-delayed sample: it is the one least polluted by jitter, which is what §4.2 asks for.
        if (!best || sample.rtt < best.rtt) this.offsets.set(from, sample);
        return;
      }

      case 'bye': {
        this.seen.delete(from);
        this.handlers.onRoster?.(this.peers());
        return;
      }

      case 'close': {
        // One person deleted the party. It is gone for everybody who heard it; a device that was offline
        // keeps its card until its own week runs out, which is the honest limit of having no server.
        this.seen.delete(from);
        this.handlers.onRoster?.(this.peers());
        this.handlers.onClosed?.(from);
        return;
      }

      case 'extend': {
        const at = num(message.expiresAt);
        if (at > this.expiresAt) {
          this.expiresAt = at;
          this.extended = true;
          this.handlers.onNotice?.('Someone extended the party');
        }
        return;
      }

      default:
        return;
    }
  }

  /**
   * `seq` is monotonic **per sender**, and that is the only ordering a public broker can break.
   *
   * Two people pressing at once is not solved by comparing their counters — they are unrelated numbers — but by
   * everyone applying both and the drift loop settling on the last one that landed. What must never happen is a
   * message arriving late and dragging the picture backwards, and that is exactly what this drops.
   */
  private accept(from: string, seq: number): boolean {
    const prev = this.lastSeq.get(from) ?? -1;
    if (seq <= prev) return false;
    this.lastSeq.set(from, seq);
    return true;
  }

  /**
   * Is this message's decision newer than the last one made **here**?
   *
   * `accept` orders one sender's messages against each other; this orders *devices* against each other, which is the
   * thing `seq` cannot do. Without it the room's own heartbeat undid a pause: the leader re-sent "playing: true" every
   * two seconds, and whichever message happened to land last won, so pressing pause could be silently reversed a
   * moment later on the other side.
   *
   * A lower clock means the decision was made before ours → history, drop it. A higher one teaches us the current
   * time and is accepted. Equal means both devices acted at the same logical instant, and the higher participant id
   * wins — arbitrary, but the same arbitrary answer on both sides, which is all that matters.
   *
   * A peer that sends **no** clock at all is an older build talking to this one, and is taken at face value: dropping
   * its messages because they are "old" would silently break a party between a phone that has not been rebuilt yet and
   * a browser that has.
   */
  private outranksLocal(clock: unknown, from: string): boolean {
    if (typeof clock !== 'number' || !Number.isFinite(clock)) return true;
    const peer = clock;
    if (peer < this.lamport) {
      console.log('[party] dropping a decision that predates ours (' + peer + ' < ' + this.lamport + ')');
      return false;
    }
    if (peer === this.lamport && from <= this.id) return false;
    if (peer > this.lamport) this.lamport = peer;
    return true;
  }

  private applyState(state: WireState): void {
    const before = this.state?.intent ?? null;
    this.state = state;
    this.stateAtLocal = Date.now();
    this.actor = state.id;
    this.expiresAt = Math.max(this.expiresAt, state.expiresAt);
    const first = !this.heardAnyState;
    this.heardAnyState = true;
    this.handlers.onRemoteState?.({
      intent: state.intent,
      position: state.position,
      playing: state.playing,
      at: state.at,
      seq: state.seq,
      actor: state.id,
      offset: this.offsetFor(state.id),
      first,
      intentChanged: !sameIntent(before, state.intent),
      expiresAt: state.expiresAt,
    });
  }

  // -------------------------------------------------------------------------------------------
  // Timers

  private onTick(): void {
    if (this.stopped) return;
    this.ticks++;
    const now = Date.now();

    // Presence: 18 s of silence is the whole definition of "gone" (§4.1).
    const before = this.seen.size;
    for (const [id, at] of [...this.seen]) {
      if (now - at > PRESENCE_TIMEOUT_MS) this.seen.delete(id);
    }
    if (before !== this.seen.size) this.handlers.onRoster?.(this.peers());

    // The 2 h cap, checked here rather than trusted from a peer's message: a room that is over is over even if the
    // last person did not notice.
    if (now >= this.expiresAt) {
      this.handlers.onEnded?.('This party has ended');
      this.leave();
      return;
    }
    if (this.canExtend && this.ticks % 60 === 0) this.handlers.onNotice?.('This party ends in 5 minutes');

    if (this.status !== 'live') return;

    // Clock offset: three rounds as soon as the link is up, then every 30 s (phone clocks drift).
    //
    // Timed, not counted in ticks. The first version keyed this on `ticks === 1`, and ticks advance from the moment
    // the room is created — so a phone that took four seconds to reach its broker skipped its only offset round and
    // went thirty seconds without one. Until an offset is measured, `targetPosition` treats the peer's clock as ours,
    // and two phones that disagree by a few seconds will chase each other for those thirty seconds.
    if (this.lastPingAt === 0 || now - this.lastPingAt >= OFFSET_REFRESH_MS) {
      this.lastPingAt = now;
      this.ping(0);
    }

    // Heartbeat. Whoever acted last keeps the room's clock running; everyone else stays quiet so two phones do not
    // publish conflicting states twice a second.
    if (this.ticks % Math.round(HEARTBEAT_MS / TICK_MS) !== 0) return;
    const iAmActor = this.actor === this.id;
    const silentTooLong = now - this.stateAtLocal > TAKEOVER_SILENCE_MS;
    if (!iAmActor && !(silentTooLong && this.iShouldTakeOver())) return;
    const current = this.read();
    // A follower taking over while the room is paused has nothing to keep alive: a paused room is not drifting.
    if (!iAmActor && !current.playing) return;
    // `false`: a heartbeat repeats the current logical clock. Advancing it here would let two seconds of idle ticking
    // outrank a pause somebody is pressing.
    this.publishState(current.position, current.playing, false);
  }

  /**
   * Who picks the state up when the last actor's app is gone.
   *
   * The lowest participant id among those present wins, and only that one: any rule is arbitrary, but it has to be
   * the *same* arbitrary rule on every device, and it has to name exactly one peer — otherwise two phones take over
   * in the same second, each declares itself the actor, and the room oscillates instead of settling.
   */
  private iShouldTakeOver(): boolean {
    return this.peers()[0] === this.id;
  }

  private onTransport(status: TransportStatus, detail: string): void {
    this.brokerLabel = detail;
    if (status === 'live') {
      this.setStatus('live', detail);
      // Publish the parked seed exactly once, then say hello so an established room answers with its live state.
      if (this.seed) {
        const seed = this.seed;
        // Publish *before* clearing the seed: `publishState` asks `currentIntent()` what is playing, and until the
        // state exists the seed is the only answer. Clearing it first published nothing at all, which is how a host
        // sat in a room with no state and a guest had nothing to follow.
        this.publishState(seed.position, seed.playing);
        this.seed = null;
      } else {
        this.transport.publish(JSON.stringify({ t: 'hello', v: 1, id: this.id }));
      }
      this.handlers.onRoster?.(this.peers());
      return;
    }
    if (status === 'connecting') {
      // "Reconnecting" is only worth saying once the party has been live; a first connect has its own words.
      this.setStatus(this.status === 'idle' ? 'connecting' : 'reconnecting', detail);
      return;
    }
    this.setStatus('down', detail);
  }

  private setStatus(status: PartyStatus, detail: string): void {
    if (this.status === status && status !== 'live') return;
    this.status = status;
    this.handlers.onStatus?.(status, detail);
  }
}

/**
 * Tell a room it has been deleted from outside it.
 *
 * The shelf's delete button is pressed with no room open, so one short-lived connection publishes the single
 * `close` message and drops the socket. A broker that never answers gives up after eight seconds.
 */
export function announcePartyClosed(code: string): void {
  const id = createParticipantId();
  const transport = new PartyTransport(topicFor(normaliseCode(code)), id, {
    onStatus: (status) => {
      if (status !== 'live') return;
      transport.publish(JSON.stringify({ t: 'close', v: 1, id }));
      setTimeout(() => transport.stop(), 400);
    },
  });
  transport.start();
  setTimeout(() => transport.stop(), 8000);
}

/** For the screen: "2 watching" and "via broker.emqx.io" want the same short name. */
export { brokerName };
