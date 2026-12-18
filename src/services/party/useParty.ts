// The party, bound to whatever player the screen is using.
//
// This file is the seam WATCH-PARTY-INVITES.md §12 calls the one real risk: the party reads `currentTime` and
// writes `currentTime` / `playbackRate` / `play`, which is the same surface playback itself depends on. Two rules
// keep "additive" honest:
//
//   - with no room, nothing here subscribes, reads or writes — the loop returns on its first line;
//   - every write the party makes is followed by a *suppression window*, so the party cannot mistake its own seek
//     for a person's thumb and publish it back into the room.
//
// The loop is one timer at 1 Hz rather than a `timeUpdate` subscription, because a party needs a steady beat more
// than it needs every frame: a correction decision made twice a second is indistinguishable from one made ten
// times, and the 0.3 s dead zone in `sync.ts` is wider than the interval.
//
// Local actions are *detected*, not hooked. The player hands its whole control surface to the platform (no custom
// chrome yet, per PLAYER-UI-SPEC.md), so there is no press handler to wrap for a seek or a pause from the system
// controls. What there is, is a position: if the playhead moved somewhere the clock cannot explain, a person moved
// it.

import { useCallback, useEffect, useRef, useState } from 'react';

import { createSecret, driftAction, inSync, normaliseCode } from './sync';
import { PartyRoom, type PartyIntent, type PartyStatus } from './room';
import { removeParty } from './registry';

export type PartyControls = {
  /** The player's playhead, in seconds. */
  position: () => number;
  playing: () => boolean;
  /** False while nothing is loaded: a party with no stream is not "behind", it is empty. */
  ready: () => boolean;
  /**
   * The player's own status (`idle` / `loading` / `readyToPlay` / `error`).
   *
   * Needed because `playing` is not a reliable statement of intent on every platform: AVPlayer keeps its rate
   * through a rebuffer, but ExoPlayer reports "not playing" while it is filling its buffer. A stall would otherwise
   * be published as a pause, and a pause from anyone pauses everyone (§4) — so one person's bad Wi-Fi would stop the
   * film in the other room. While the player is loading, this loop concludes nothing.
   */
  status: () => string;
  /** What this screen is playing right now, so a state that agrees with it is not re-opened. */
  currentIntent: () => PartyIntent | null;
  seek: (to: number) => void;
  play: () => void;
  pause: () => void;
  /** 0.98 / 1.00 / 1.02: the nudge that closes a small gap without a visible hitch (§4.2). */
  setRate: (rate: number) => void;
  /** The room changed what is playing; the screen owns opening an item and an episode. */
  onIntent?: (intent: PartyIntent, seekTo: number, playing: boolean) => void;
};

export type PartySeed = { intent: PartyIntent; position: number; playing: boolean };

export type PartyView = {
  active: boolean;
  status: PartyStatus;
  code: string;
  peers: string[];
  relay: string;
  /** Seconds behind the room's target, or null when there is nothing to be behind. */
  behind: number | null;
  /** Whether the room is playing, so "in sync" is never claimed of a paused room. */
  playing: boolean;
  /** What the room's last state says (not the local player): the screen's deferred autoplay defers to it. */
  roomPlaying: boolean;
  /** A party-initiated play never started: the platform needs a tap (browser autoplay policy). */
  blocked: boolean;
  /** Pressing this is the user gesture the platform wants; call it straight from the press handler. */
  tapToPlay: () => void;
  notice: string;
  start: (seed: PartySeed) => string;
  join: (codeOrLink: string) => boolean;
  /**
   * Reopen a saved party: the same code, seeded with what it was watching.
   *
   * A saved party with nobody in it has no live state to answer a `hello`, so an ordinary join would wait
   * for a message nobody sends. Starting the same code with the saved intent makes this device the one
   * holding the state, and the next person to tap the card hears it.
   */
  resume: (codeOrLink: string, seed: PartySeed) => boolean;
  leave: () => void;
  /** Delete the party for everyone who has joined, then leave it. */
  close: () => void;
  extend: () => void;
  canExtend: boolean;
  /** A person here pressed play/pause/seek. `playing` is the event's answer when there is one. */
  noteLocal: (playing?: boolean) => void;
  /** The episode changed here, so the room should change too. */
  noteIntent: (intent: PartyIntent) => void;
  dismissNotice: () => void;
};

/** Long enough for the player to apply a seek or a rate and report it, short enough not to miss a real press. */
const SUPPRESS_MS = 1200;
/**
 * How close to the pause position is close enough: the same dead zone `inSync` uses. Two devices pausing
 * "at the same moment" from wherever each had drifted to is not the same moment, and the room names one frame.
 */
const PAUSE_ALIGN_SEC = 0.25;
/**
 * How long the party keeps asking a player to start before concluding the platform refused. A browser
 * that wants a user gesture does not report an error — the video simply stays paused — so the only signal
 * is that nothing started after the ask.
 */
const BLOCKED_AFTER_MS = 4000;
/** A rate nudge is a few seconds of 1.02×, not a new speed setting. */
const NUDGE_MS = 4000;

export function useParty(controls: PartyControls): PartyView {
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState<PartyStatus>('idle');
  const [code, setCode] = useState('');
  const [peers, setPeers] = useState<string[]>([]);
  const [relay, setRelay] = useState('');
  const [behind, setBehind] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [notice, setNotice] = useState('');
  const [canExtend, setCanExtend] = useState(false);

  /**
   * Push the drift figure at React only when the *answer* changes.
   *
   * The loop runs at 1 Hz and this screen is a long one, so a re-render for every fractional wobble of a number
   * nobody reads is a bad trade. A tenth of a second of resolution and the sync boundary are the only two things
   * the indicator can say, so they are the only two things that cause a render.
   */
  const pushBehind = useCallback((value: number | null) => {
    const next = value == null ? null : inSync(value, 0) ? 0 : Math.round(value * 10) / 10;
    setBehind((prev) => {
      if (prev === next) return prev;
      if (prev == null || next == null) return next;
      if (Math.abs(prev - next) < 0.15 && (prev === 0) === (next === 0)) return prev;
      return next;
    });
  }, []);

  const room = useRef<PartyRoom | null>(null);
  const controlsRef = useRef(controls);

  // The controls are a fresh object every render, and the loop must use the newest ones without re-subscribing every
  // time the screen paints. Assigned in an effect rather than during render: writing a ref while rendering is what
  // the React Compiler (enabled in `app.json`) rejects, and rightly — a ref read during render is a value React
  // cannot see change. The loop fires at 1 Hz, so "after the paint" is well before the next tick.
  useEffect(() => {
    controlsRef.current = controls;
  });

  const track = useRef<{ position: number; playing: boolean; at: number } | null>(null);
  const suppressUntil = useRef(0);
  const nudgingUntil = useRef(0);
  /** The last intent this side acted on, so a state that repeats it cannot drive a second open. */
  const lastIntentKey = useRef('');
  /**
   * The room's logical clock at the moment playback was last stopped — by anyone. Playback may not start again until
   * the clock has moved past this, which only a deliberate play can do. See partyPlay.
   */
  const pauseClock = useRef<number | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the party last asked the player to play. 0 when it is not asking; used to spot a silent refusal. */
  const playAskedAt = useRef(0);
  const blockedRef = useRef(false);
  const [blocked, setBlocked] = useState(false);
  /** The room's last state — not the local player's — so a deferred autoplay cannot start a paused room. */
  const [roomPlaying, setRoomPlaying] = useState(false);

  const markBlocked = useCallback((on: boolean) => {
    if (blockedRef.current === on) return;
    blockedRef.current = on;
    setBlocked(on);
  }, []);

  const showNotice = useCallback((text: string) => {
    if (!text) return;
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 3500);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      room.current?.leave();
      room.current = null;
    },
    [],
  );

  // -------------------------------------------------------------------------------------------
  // The one door through which the party may start playback

  /**
   * Start playback — but only because somebody has *acted* since the pause.
   *
   * **The invariant this function exists to make true: once playback has been stopped in a room, the only thing that
   * may start it again is a deliberate act — a person pressing play on one of the devices.** No heartbeat, no timer, no
   * reconnect, no recovery path, no late-arriving message.
   *
   * Two conditions, and both are needed:
   *
   *   1. the room currently says playing; and
   *   2. the room's logical clock has **advanced past** the moment it was paused.
   *
   * The second is what makes this airtight rather than merely likely. A heartbeat repeats the current clock instead of
   * bumping it, so a state that says "playing" but carries the clock of the pause cannot resume anything however many
   * times it arrives, and however stale the situation it came from. Only a real play moves the clock past the pause.
   *
   * This is deliberately a check at the point of use rather than a comment trusting the guards upstream. The rule is
   * the thing a person notices when it breaks — a film that starts itself after they stopped it — and it is worth one
   * auditable door more than a scatter of conditions that each look sufficient on their own.
   */
  const partyPlay = useCallback(() => {
    const current = room.current;
    if (!current) return;
    const aim = current.target();
    if (!aim || !aim.playing) return;
    if (pauseClock.current != null && current.actionClock <= pauseClock.current) {
      // Named, because this is the one refusal that leaves a device paused while the room runs — the symptom is a
      // picture that keeps jumping forward to keep up and never plays, and from outside there is no way to tell it
      // apart from a broken button.
      console.log(
        '[party] play held: the room has not acted since the pause (' +
          current.actionClock +
          ' <= ' +
          pauseClock.current +
          ')',
      );
      return;
    }
    // First ask, not every retry: the elapsed time since the first ask is what says the platform refused.
    if (playAskedAt.current === 0) playAskedAt.current = Date.now();
    controlsRef.current.play();
  }, []);

  // -------------------------------------------------------------------------------------------
  // The loop

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      const current = room.current;
      if (!current) return;
      const ctrl = controlsRef.current;
      if (!ctrl.ready()) {
        // No stream: nothing to correct, and a position of 0 would look like a person scrubbing to the start.
        track.current = null;
        return;
      }
      if (ctrl.status() === 'loading') {
        // Mid-rebuffer. The position is stale and the `playing` flag may be lying, so this tick draws no conclusion
        // and writes nothing — which also means no seek is issued at a player that cannot take one yet.
        track.current = null;
        return;
      }
      const now = Date.now();
      const position = ctrl.position();
      const isPlaying = ctrl.playing();
      setPlaying(isPlaying);
      if (isPlaying) {
        // It started: whatever was asked for, it worked.
        if (blockedRef.current) markBlocked(false);
        playAskedAt.current = 0;
      }

      // ---- 1. Did a person act here? ------------------------------------------------------
      // Compare the playhead with where the clock says it should be. Inside a suppression window the answer is
      // "no" by construction: the party itself just moved it.
      const prev = track.current;
      const suppressed = now < suppressUntil.current;
      let localAction = false;
      if (prev && !suppressed) {
        const elapsed = Math.max(0, (now - prev.at) / 1000);
        const predicted = prev.playing ? prev.position + elapsed : prev.position;
        const strayed = Math.abs(position - predicted) > (prev.playing ? 2.2 : 1.0);
        // A player that flips `playing` to true while the playhead does not move is not a play — the web
        // player does this after a source swap when the browser refused to start. Publishing it as a local
        // action would tell the whole room to play, which is a video starting with nobody having pressed play.
        const unbackedPlay = isPlaying && !prev.playing && position <= prev.position + 0.05;
        localAction = !unbackedPlay && (isPlaying !== prev.playing || strayed);
      }
      track.current = { position, playing: isPlaying, at: now };

      if (localAction) {
        current.publishLocal({ position, playing: isPlaying });
        suppressUntil.current = now + SUPPRESS_MS;
        pushBehind(0);
        return;
      }

      // ---- 2. Follow the room --------------------------------------------------------------
      const aim = current.target();
      if (current.isActor) {
        // We are what everyone else is following: nothing to correct, but the indicator still reads true.
        if (aim) setRoomPlaying(aim.playing);
        pushBehind(aim ? aim.behind : null);
        setCanExtend(current.canExtend);
        return;
      }
      if (!aim) {
        pushBehind(null);
        return;
      }
      setRoomPlaying(aim.playing);
      pushBehind(aim.behind);
      setCanExtend(current.canExtend);

      if (now < suppressUntil.current) return;

      // Play/pause is discrete and is obeyed before any position arithmetic: seeking to the right place while
      // running when the room is paused is worse than being in the wrong place and stopped.
      if (aim.playing !== isPlaying) {
        suppressUntil.current = now + SUPPRESS_MS;
        track.current = null;
        if (aim.playing) {
          // Starting: **play first, correct second.**
          //
          // Seeking and then calling play() in the same tick is a race the browser can lose: setting `currentTime`
          // starts a seek, and a `play()` issued into that seek is sometimes abandoned, which leaves the picture
          // frozen while the room runs on. The drift loop below aligns the two within a second of real playback, and
          // a second of being slightly off is invisible next to a film that will not start at all.
          if (!blockedRef.current) partyPlay();
          // A play the player never answers. A browser refuses `play()` without a user gesture and reports
          // no error; after asking for a few seconds, stop asking and say so — the tap the screen then offers
          // is the only thing that unblocks it.
          const askedAt = playAskedAt.current;
          if (askedAt && now - askedAt > BLOCKED_AFTER_MS) markBlocked(true);
          return;
        }
        // Stopping: **land on the pauser's frame.** Pausing where each side happened to be leaves the two
        // frozen at different moments, which is exactly what "everyone at the pause time" is not. The seek
        // comes before the stop (nothing is in flight to abort) and uses the 0.25 s dead zone, not a whole
        // second of tolerance.
        if (Math.abs(position - aim.position) > PAUSE_ALIGN_SEC) ctrl.seek(aim.position);
        ctrl.pause();
        pauseClock.current = current.actionClock;
        markBlocked(false);
        playAskedAt.current = 0;
        return;
      }

      if (!aim.playing) {
        // A paused room is not drifting, which is also why scrubbing locally while paused is free (§4.3).
        markBlocked(false);
        playAskedAt.current = 0;
        if (now > nudgingUntil.current) ctrl.setRate(1);
        return;
      }

      // A playhead that has not moved for a whole tick while the player claims to be running. A web player can
      // report `playing` after a source swap when the browser then refused to start it; chasing that with a seek
      // every second is the picture "skipping forward" without ever playing. Ask for a play instead — a play is
      // idempotent, and a seek is not.
      const moved = !prev || !prev.playing || position - prev.position > 0.05;
      if (!moved) {
        if (!blockedRef.current) partyPlay();
        const askedAt = playAskedAt.current;
        if (askedAt && now - askedAt > BLOCKED_AFTER_MS) markBlocked(true);
        return;
      }

      const action = driftAction(position, aim.position);
      if (action.kind === 'seek') {
        suppressUntil.current = now + SUPPRESS_MS;
        track.current = null;
        ctrl.seek(action.to);
        return;
      }
      if (action.kind === 'rate') {
        nudgingUntil.current = now + NUDGE_MS;
        ctrl.setRate(action.rate);
        return;
      }
      if (now > nudgingUntil.current) ctrl.setRate(1);
    }, 1000);

    return () => clearInterval(timer);
  }, [active, pushBehind, partyPlay, markBlocked]);

  // -------------------------------------------------------------------------------------------
  // Lifecycle

  const build = useCallback(
    (roomCode: string) => {
      const instance = new PartyRoom(
        roomCode,
        () => ({ position: controlsRef.current.position(), playing: controlsRef.current.playing() }),
        {
          onStatus: (s, detail) => {
            setStatus(s);
            setRelay(detail);
            if (s === 'idle') {
              setActive(false);
              setPeers([]);
              setBehind(null);
            }
          },
          onRoster: (ids) => setPeers(ids),
          onNotice: showNotice,
          onEnded: (reason) => {
            showNotice(reason);
            room.current?.leave();
            room.current = null;
            setActive(false);
            setStatus('idle');
          },
          onClosed: () => {
            // Someone deleted the party. Forget it here too, and stop following the room.
            showNotice('This party was deleted');
            void removeParty(roomCode);
            room.current?.leave();
            room.current = null;
            setActive(false);
            setStatus('idle');
            setPeers([]);
            setBehind(null);
            setCode('');
          },
          onRemoteState: (state) => {
            const ctrl = controlsRef.current;
            setRoomPlaying(state.playing);

            /**
             * The pause latch, set or cleared **before** anything that can return early.
             *
             * A play carries a clock that `outranksLocal` has already accepted as newer than this device's own last
             * action, so a play arriving here is somebody's press and the latch must open. Leaving it closed is what
             * happened before: the phone paused (latching this side), pressed play again, and the web stayed paused —
             * the latch outlived the pause it was guarding, the drift loop kept seeking towards a running room, and the
             * picture skipped forward forever without ever playing.
             *
             * It sits above the intent branch for the same reason: a device whose episode differs returns there, and
             * anything set after that return would never run for it again.
             */
            if (state.playing) pauseClock.current = null;
            else pauseClock.current = room.current?.actionClock ?? null;

            // A different episode is a real change of subject: it cannot be done by seeking, so the intent goes up to
            // the screen rather than the position.
            //
            // The comparison is against the intent of the player right now, not against what the message says it
            // replaces: a state has no idea what this device is doing, and a host must never reopen the item it is
            // already on because a guest echoed the room's state back at it.
            const mine = ctrl.currentIntent();
            const differs =
              !mine ||
              mine.itemId !== state.intent.itemId ||
              mine.season !== state.intent.season ||
              mine.episode !== state.intent.episode;

            if (differs) {
              // `differs` alone is not enough to act on: a guest whose own side cannot open the title has no intent of
              // its own, so it would differ on *every* heartbeat — two seconds apart, for the length of the film — and
              // re-resolve a stream it has already failed to open. Act once per distinct intent instead; a person can
              // still retry by hand, and the host advancing an episode is a new key.
              //
              // Nothing touches the player here: the screen is about to load a different thing, and poking a player
              // mid-swap is how sync turns into an unwanted seek on somebody's screen.
              const key = state.intent.itemId + '|' + String(state.intent.season) + '|' + String(state.intent.episode);
              if (key === lastIntentKey.current) return;
              lastIntentKey.current = key;
              ctrl.onIntent?.(state.intent, state.position, state.playing);
              // Opening a stream takes seconds, so detection must stay quiet while it happens.
              suppressUntil.current = Date.now() + 6000;
              track.current = null;
              return;
            }

            // Play and pause are discrete and shared, so they are applied **now** rather than on the next one-second
            // tick. This is what makes the ordinary pause button universal: a person presses pause on their own
            // player, that is published as the room's position, and here it is obeyed within the network's latency
            // instead of a second later. The seek comes with it — stopping is only "together" if it stops on the frame
            // the room named, not on whatever frame this device had drifted to.
            //
            // The player is only touched when it is showing the same thing the room is and is actually loaded. A room's
            // state arriving while this device has nothing on screen, or is still resolving, must not start playback
            // of something the person has not asked for yet; the loop below picks the correction up the moment the
            // right thing is ready.
            if (!ctrl.ready()) return;
            const aim = room.current?.target();
            if (!aim) return;

            if (!aim.playing) {
              // A pause is alignment even when this side is already paused: both may have stopped at slightly
              // different moments, and the room names the pauser's frame. Only touch the player when something
              // actually changed, so a paused heartbeat does not wipe the local-action reference every 2 s.
              let applied = false;
              if (Math.abs(ctrl.position() - aim.position) > PAUSE_ALIGN_SEC) {
                ctrl.seek(aim.position);
                applied = true;
              }
              if (ctrl.playing()) {
                ctrl.pause();
                applied = true;
              }
              if (applied) {
                suppressUntil.current = Date.now() + SUPPRESS_MS;
                track.current = null;
              }
              markBlocked(false);
              playAskedAt.current = 0;
              return;
            }

            // A playing state. Same ordering as the loop: a resume plays first and is aligned afterwards, because
            // a seek issued in the same tick as `play()` can abort it.
            if (ctrl.playing()) return;
            partyPlay();
            suppressUntil.current = Date.now() + SUPPRESS_MS;
            track.current = null;
          },
        },
      );
      room.current = instance;
      // A new room starts with no history: its first state must be allowed to drive an open even when it names the
      // same episode the last room happened to be on.
      lastIntentKey.current = '';
      pauseClock.current = null;
      setCode(instance.code);
      setActive(false);
      return instance;
    },
    [showNotice, partyPlay, markBlocked],
  );

  const start = useCallback(
    (seed: PartySeed) => {
      const instance = build(createSecret());
      instance.start(seed);
      setActive(true);
      setStatus('connecting');
      setPeers([instance.id]);
      playAskedAt.current = 0;
      markBlocked(false);
      setRoomPlaying(seed.playing);
      return instance.code;
    },
    [build, markBlocked],
  );

  const join = useCallback(
    (codeOrLink: string) => {
      const parsed = normaliseCode(codeOrLink);
      if (parsed.replace(/-/g, '').length !== 12) return false;
      const instance = build(parsed);
      instance.start();
      setActive(true);
      setStatus('connecting');
      setPeers([instance.id]);
      playAskedAt.current = 0;
      markBlocked(false);
      return true;
    },
    [build, markBlocked],
  );

  const resume = useCallback(
    (codeOrLink: string, seed: PartySeed) => {
      const parsed = normaliseCode(codeOrLink);
      if (parsed.replace(/-/g, '').length !== 12) return false;
      const instance = build(parsed);
      instance.start(seed);
      setActive(true);
      setStatus('connecting');
      setPeers([instance.id]);
      playAskedAt.current = 0;
      markBlocked(false);
      setRoomPlaying(seed.playing);
      return true;
    },
    [build, markBlocked],
  );

  const close = useCallback(() => {
    const current = room.current;
    // `closeParty()` sends the close and leaves the socket a moment later; the screen forgets the room now.
    if (current) current.closeParty();
    room.current = null;
    track.current = null;
    suppressUntil.current = 0;
    lastIntentKey.current = '';
    pauseClock.current = null;
    setActive(false);
    setStatus('idle');
    setPeers([]);
    setCode('');
    setBehind(null);
    playAskedAt.current = 0;
    markBlocked(false);
    setRoomPlaying(false);
    controlsRef.current.setRate(1);
  }, [markBlocked]);

  const leave = useCallback(() => {
    room.current?.leave();
    room.current = null;
    track.current = null;
    suppressUntil.current = 0;
    lastIntentKey.current = '';
    pauseClock.current = null;
    setActive(false);
    setStatus('idle');
    setPeers([]);
    setCode('');
    setBehind(null);
    playAskedAt.current = 0;
    markBlocked(false);
    setRoomPlaying(false);
    // A rate left at 0.98 or 1.02 after a nudge would follow the person out of the room.
    controlsRef.current.setRate(1);
  }, [markBlocked]);

  /**
   * The tap the platform was waiting for.
   *
   * A browser blocks `play()` with sound until the page gets a user gesture. This is called straight from
   * the press handler so the call is inside the gesture, which is the only place it is allowed. The room is
   * still paused or playing on its own terms; this only starts this device's player.
   */
  const tapToPlay = useCallback(() => {
    const current = room.current;
    if (!current) return;
    markBlocked(false);
    playAskedAt.current = Date.now();
    // Tapping play is a deliberate act: the pause latch must not hold it.
    if (current.target()?.playing) pauseClock.current = null;
    controlsRef.current.play();
  }, [markBlocked]);

  const extend = useCallback(() => {
    room.current?.extend();
    setCanExtend(room.current?.canExtend ?? false);
  }, []);

  const noteLocal = useCallback(
    (playing?: boolean) => {
      const current = room.current;
      if (!current) return;
      // Decide by *what the room says*, not by a stopwatch.
      //
      // The room's last word is the reference: a change that agrees with it is the party's own doing — that is the echo
      // to suppress — and a change that disagrees can only have come from a person, which must always win. The first
      // version used a 1.2 s timer instead, and the consequence was the bug where pressing pause made the video start
      // again a second later: the pause arrived inside the window, was dropped, the room still said "playing", and the
      // drift loop politely pressed play.
      const ctrl = controlsRef.current;
      const aim = current.target();
      // The playingChange event knows the new state; a getter read moments later can already have moved on
      // (some players flip `playing` asynchronously). Prefer the event's answer when there is one.
      const mine = typeof playing === 'boolean' ? playing : ctrl.playing();
      if (aim && aim.playing === mine) return;
      // Publish the position *now*, with the state the person just chose, so "pause at this frame" means this frame.
      current.publishLocal({ position: ctrl.position(), playing: mine });
      // A person pressed something. If it was pause, this is the clock playback may not restart behind.
      pauseClock.current = mine ? null : current.actionClock;
      setRoomPlaying(mine);
      if (mine) playAskedAt.current = Date.now();
      else playAskedAt.current = 0;
      markBlocked(false);
      suppressUntil.current = Date.now() + SUPPRESS_MS;
      track.current = null;
    },
    [markBlocked],
  );

  const noteIntent = useCallback((intent: PartyIntent) => {
    const current = room.current;
    if (!current) return;
    const roomIntent = current.intentNow;
    // Opening an episode because the room asked for it must not be published back as if it were a local choice.
    if (
      roomIntent &&
      roomIntent.itemId === intent.itemId &&
      roomIntent.season === intent.season &&
      roomIntent.episode === intent.episode
    ) {
      return;
    }
    current.publishIntent(intent);
    // Record what this side is now on, before the screen has re-rendered to say so.
    //
    // This is what makes two people pressing "next episode" at the same moment harmless. `currentIntent()` reads the
    // player's *rendered* intent, which still names the episode being left for a frame or two after the advance — long
    // enough for the other person's identical intent to arrive, look like a change of subject, and drive a second open
    // of the episode this side is already starting. Claiming the key here means the echo matches and is ignored.
    lastIntentKey.current = intent.itemId + '|' + String(intent.season) + '|' + String(intent.episode);
    setRoomPlaying(true);
    suppressUntil.current = Date.now() + 4000;
    track.current = null;
  }, []);

  return {
    active,
    status,
    code,
    peers,
    relay,
    behind,
    playing,
    roomPlaying,
    blocked,
    notice,
    tapToPlay,
    start,
    join,
    resume,
    leave,
    close,
    extend,
    canExtend,
    noteLocal,
    noteIntent,
    dismissNotice: () => setNotice(''),
  };
}

/**
 * The words the sheet shows, so "in sync" is never claimed — it is computed (`WATCH-PARTY-INVITES.md` §4.2).
 *
 * `playing` is passed in rather than assumed: a paused room is not "in sync", it is paused, and saying otherwise is
 * exactly the dishonesty the spec forbids.
 */
export function partyStatusLabel(status: PartyStatus, behind: number | null, playing: boolean): string {
  if (status === 'connecting') return 'Connecting…';
  if (status === 'reconnecting') return 'Reconnecting…';
  if (status === 'down') return 'No relay — you are watching alone';
  if (status === 'idle') return '';
  if (!playing) return 'Paused together';
  if (behind == null) return 'Waiting for the room';
  if (inSync(behind, 0)) return 'In sync';
  return behind.toFixed(1) + ' s behind';
}

/**
 * The player button's version, which has to fit in the corner of a video.
 *
 * Short is the whole point: "0.4 s behind" beside a film is information, "No relay — you are watching alone" is a
 * paragraph, so the chip names the state and the sheet explains it.
 */
export function partyChipLabel(status: PartyStatus, behind: number | null): string {
  if (status === 'connecting') return 'Connecting';
  if (status === 'reconnecting') return 'Reconnecting';
  if (status === 'down') return 'Offline';
  if (behind == null) return 'Party';
  if (inSync(behind, 0)) return 'In sync';
  return behind.toFixed(1) + 's behind';
}
