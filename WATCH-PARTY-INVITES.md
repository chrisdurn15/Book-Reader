# The app's own watch party: invites, rooms, and why it beats SharePlay here

Decision recorded: **no SharePlay.** The party is a first-class feature of this app, built on the transport
measured in `WATCH-PARTY.md` (anonymous MQTT over `wss://`) and on drift correction we own.

> **Status: P0 and P1 built. P2 is partial (the 2 h cap and its one-shot extension are in; sealed payloads are not).
> P3 open.**
>
> `src/services/party/sync.ts` is §4.1 and §4.2 as pure functions with no imports: room-code creation and
> normalising, the invitation and its share message, `parseInvite` for a URL, a route's params **or a bare code**, NTP
> clock offset from ping/pong, `targetPosition`, and `driftAction` — nothing under 300 ms, a 0.98/1.02 rate nudge for
> 0.3–1.5 s, a seek only past 1.5 s because a seek lands on a keyframe and is measured in seconds. Also the 2 h cap,
> the 18 s presence timeout and the one-shot extend.
>
> `src/services/party/room.ts` is **the room** — the thing this document used to say was honestly not built. No owner,
> shared control, `seq` monotonic per sender, a roster derived from presence rather than edited, leadership handed to
> the lowest present id when the last actor goes quiet. It rides `transport.ts` (a broker list with health, the same
> rule `sources-policy.ts` applies to providers) over `mqtt.ts`, which is MQTT 3.1.1 written by hand on React Native's
> own `WebSocket` — no library, no native module, nothing to rebuild.
>
> `src/services/party/useParty.ts` binds that to the player: a 1 Hz loop, a suppression window after every write of
> its own, and local actions detected from the playhead rather than hooked, because the platform still draws the
> controls. `src/components/PartySheet.tsx` is the interface, `src/app/party/[code].tsx` is the landing route.
>
> **What was proven, and how.** Two `PartyRoom` instances against `broker.emqx.io`, from Node: both reach `live`, the
> host's intent arrives intact, the measured clock offset is −2 ms, the roster shows both, a pause from the host
> reaches the guest at the host's position, and a playing target advances with the clock. The packet codec is
> byte-exact and reassembles packets split across frames.
>
> **What is still unverified: React Native's `WebSocket` with the `mqtt` subprotocol on a device** — §11.1, unchanged.
> The round trip is proven from a desktop Node runtime, which is one step closer than the original Python sockets and
> still not a phone.
>
> Four P0 defects were found and fixed while building P1 — a dropped `sentAt`, a host that never paused, a missing
> `playing` flag, and `playEpisode` overwriting the party's seek with a resume position. `HANDOFF.md` lists them.
> One more was found by the tests: `normaliseCode` used to **truncate** to twelve characters, which turned a
> thirteen-character code into a different valid room.

---

## 1. "Isn't SharePlay the easiest?" — easy to imagine, not easy to ship

| | SharePlay | This app's party |
| --- | --- | --- |
| Native module | **yes** | **no** |
| Apple entitlement + rebuild | **yes** | **no** |
| Works on Android | **no** | **yes** |
| Works outside a FaceTime call | **no** | **yes** |
| Works when one person is on a TV / tablet | **no** (needs the call on that device) | **yes** |
| Sync code we own | no | yes — but it is ~120 lines of pure functions |
| Invite mechanism | the FaceTime call itself | **the one thing we have to design** (§3) |
| Failure mode | "start a FaceTime call first" | "paste the code" |

SharePlay's advantage is exactly one thing: **the invite is free, because the call already exists.** Take
away the call and you are back to needing a way to get a code to a person — which is the whole of §3, and it
is solvable in an afternoon in a way that `GroupActivities` is not.

---

## 2. What the two sides actually share (this is why the feature is small)

`src/services/videoSearch/playback.ts` already defines the seam:

```ts
resolveStream(pageUrl) → { url, headers, providerId }
```

…where `pageUrl` is `vidlink.pro/tv/<tmdbId>/<season>/<episode>`. **That URL is the intent.** It carries the
whole "what are we watching" question, and each client resolves its own signed stream from it — which is
exactly what makes a party legal and simple (nothing is proxied, nothing is redistributed).

So the party has **no new resolution logic**. The wire carries:

```
{ intent: pageUrl, position: 742.3, playing: true, at: <senderClockMs>, seq: 41 }
```

and each side calls the same `resolveStream` it already calls when a person taps an episode.

---

## 3. How people invite each other

Four mechanisms, in the order I would build them.

### 3a. Room code + the system share sheet — the default

The room is a short human code; the invitation is a **message**, not a protocol.

```
Watch with me on BookReader
Code: AMBER-7Q2
Open: bookreader://party/AMBER-7Q2
```

- Created with `Share.share({ message })` from React Native — no dependency, works to Messages, WhatsApp,
  Signal, Mail, AirDrop, and to the clipboard.
- Joined with a paste field (or the deep link). The code is the only secret; `app.json` already declares
  `"scheme": "bookreader"`, so the link form works in a built app (in Expo Go it is `exp://…`, which is fine
  for development).
- The code must be **long enough to be unguessable** (~12 chars base32 ≈ 60 bits) and **short enough to
  retype** — `AMBER-7Q2-K3` is the compromise. Do not use 4-digit codes on a public broker.

### 3b. The deep link carries the whole invitation — the magic one

```
bookreader://party/AMBER-7Q2K3?t=724&u=vidlink.pro%2Ftv%2F326%2F1%2F6
```

The guest does **not** search for anything. They tap the link, the app joins the room, resolves the intent,
and seeks to `t + (now - sentAt)`. That single link is the difference between "join my party" and "join my
party, it's Red Dwarf, season 1 episode 6, we're 12 minutes in".

`expo-linking` is already a dependency; the route is a new `src/app/party.tsx` screen (or a handler in
`videos.tsx`). Caveat worth knowing now: **custom schemes are not tappable in every app** — so the share
message always contains the plain code as well, and the link is the bonus, not the mechanism.

#### 3b.1 The link, end to end — and the four things it cannot do

Yes: one person starts a party, the app makes a link, and anyone with the app who taps it lands in the same
place. Precisely:

```
A: Play → "Watch together"           room created, player pauses, state captured
A: Share                             bookreader://party/<secret>?t=<seconds>&u=<intent>
B: taps the link                     the OS opens the app with that URL
B: app parses it                     room secret · intent (tmdb id, season, episode) · start position
B: joins the topic                   hello → leader replies with the live state (not the stale one)
B: resolves the intent locally       resolveStream(intent) → a stream of its own
B: syncs, then plays                 seek to leader's position + elapsed, then follow
```

The link carries **three things**, and that is why it is more than a room code:

1. **the secret** — which room to join (and it is the credential: anyone holding it can join),
2. **the intent** — `vidlink.pro/tv/326/1/6`, so the guest never searches and never has to be told what is
   playing,
3. **a timestamp** — so the guest can start *immediately* at roughly the right place, even before the room's
   live state arrives, and so a link that outlives its room is still a "watch this, from here" link.

Four honest limitations:

- **If the app is not installed, the link does nothing.** A custom scheme has no web fallback. The person has
  to install the app and tap again — or type the code. Making the link work for non-users needs a **universal
  link**: `https://<domain>/party/<secret>?…` with an `apple-app-site-association` file (iOS) and
  `assetlinks.json` (Android) plus a landing page saying "get the app". That is static hosting, it is the only
  hosting this feature would ever want, and it is a phase of its own rather than part of P1.
- **The room can be dead by the time they tap.** Then the guest gets "that party has ended" *and* a button
  to start a fresh party **from the same intent** — which is why the intent rides in the link rather than
  only in the room.
- **The guest's own resolver may refuse.** They join the room, cannot play, and the room carries on; the link
  cannot fix a network that the CDN refuses.
- **Joining is not instantaneous.** Resolving plus buffering takes a second or three, and then the guest jumps
  to the *current* position — so expect "Getting it ready…" and then a jump forward, not a start at the
  timestamp in the link.

Two behavioural decisions worth settling now:

- **Should the guest auto-play?** If the host is playing, yes — after sync, with a 3 s countdown that can be
  cancelled (a film jumping to 12:04 unannounced is worse than a pause).
- **Is the link reusable?** Yes — it is a credential like a meeting link: anyone who taps it joins, a whole
  group chat can pile in, and **rotating the code invalidates every old link at once** (that is the "close
  the room" control).


### 3c. A spoken passphrase — no sending at all

Two people already talking (FaceTime, a call, across a room) can simply agree on three words:

```
"amber otter lantern"  →  topic = sha256("bookreader/party/v1/amber-otter-lantern")
```

Both type it, both land in the same room. Zero messaging, zero link, and a third person in the same call can
join by hearing it. This also removes the "who do I send the code to" problem entirely, and it is the one
mechanism that works when the two people have no messaging channel in common.

### 3d. QR code — for the same room

Same payload as the link, shown as a QR and scanned. Needs `expo-camera` (not currently installed), so it is
the last of the four, and only worth it for "we're in the same house".

### What not to build

- **Contacts or phone-number matching.** That is a directory, i.e. a server, and it turns a local feature
  into a privacy policy.
- **Accounts.** A party does not need to know who anyone is. A random participant id and an optional display
  name typed at join is enough.
- **A hosted invite service.** The deep link and the code are already the invite; adding a redirector only
  adds something to be down.

---

## 4. Two or three or eight people

MQTT is pub/sub, so a room is free of the two-person limit: the topic is the room, every participant
publishes and subscribes.

- **Presence**: every client publishes `hello` on join and a small heartbeat every 6 s; the roster is the set
  of participants heard in the last 18 s. Leave = `bye`, or just absence. Nobody owns the list, so nothing
  can leak it.
- **Cap**: 8. Above that the heartbeats and the "wait for me" negotiation get noisy, and a public broker
  topic becomes a crowd.
- **Control is shared — decided.** Play, pause and seek from **anyone** apply to everyone; there is no
  host-only mode by default. That is what makes it feel like sitting in the same room: if B pauses to answer
  the door, A's film pauses too. The "leader" in §6 is therefore **whoever acted last**, not a permanent
  role, and `seq` decides between simultaneous presses. Say who did it ("Sam paused") instead of letting the
  picture stop unexplained.
- **The leader is a role, not a person**: if the last actor's app is backgrounded for 30 s, the next
  longest-present participant takes over the heartbeats, so the room never freezes on a dead phone.
- **Auto-play on join — decided.** A guest who joins while the room is playing starts playing too, after
  sync, behind a **3-second cancellable countdown** ("Starting at 12:04 · Cancel"); a guest joining a paused
  room lands paused. The countdown exists because a film silently jumping twelve minutes in is worse than a
  pause.

### 4.1 Room lifetime: nobody owns it, the last one out closes it, and 2 h caps it

There is **no creator role**. The room is a secret and a shared state; whoever is in it is equal. That removes
three rules and leaves three:

| | Rule |
| --- | --- |
| **No owner, no close button** | Anyone can join with the link, anyone can leave, and no single person can end it for the others. Control being shared (§4) and ownership not existing are the same decision, seen from two sides. |
| **Last person out closes it** | Leaving publishes `bye`; the roster is what was heard in the last 18 s. When the last participant stops publishing, the room **is** closed — there is no server to hold it open. A link opened after that answers "that party has ended" and offers to start a fresh one from the same intent (new secret, same title and timestamp). |
| **Hard cap of 2 hours from creation** | `expiresAt = createdAt + 2h`, carried on every state. The cap is what stops a room that one person left paused from sitting joinable all evening: if some people leave and one stays behind, the link dies at the two-hour mark regardless. It is also the only kill switch — since nobody can close a room someone else is in, expiry is what guarantees an invite is not permanent. |

**On the 2-hour cap and long films.** A three-hour film would outlive its room, so the app warns at T-5 min
("this party ends in 5 minutes") and any participant can **extend it once for another 2 h** with one tap
(published in `state`). Extension is deliberate and visible, so the cap still means what it says: a link is
good for a session, never forever.

**What a guest sees, in order:** the room is live → auto-play after the countdown. The room is silent but the
link is inside its 2 h → "that party has ended", plus "start a new party from here" (same intent, same
timestamp). The link is past `expiresAt` → the same, no exception.

### 4.2 How do we know everyone is in sync, at any distance?

We cannot promise frame-perfect playback, and nobody can over the open internet. What we *can* promise is an
error that is **bounded and does not grow with distance**, and we can measure it. Three things do the work:

**1. State carries a timestamp, never "now".** A message is
`{position: 742.3, playing: true, at: <sender's clock>}` — not an instruction to act on arrival. So the time a
message spends in flight does not shift *where* the playhead should be; it is added back:

```
target = position + (localNow − (at + offsetToSender))
```

**2. The offset is measured, per peer, not assumed.** Four timestamps through the relay, NTP-style:

```
A → B  ping   t0 (A clock)
B      recv   t1 (B clock)
B → A  pong   t2 (B clock)
A      recv   t3 (A clock)

offset = ((t1 − t0) + (t2 − t3)) / 2
rtt    =  (t3 − t0) − (t2 − t1)          // the part that is network, not clock
```

The only irreducible error is **half the path asymmetry** plus jitter. Measured from this machine today, one
relay round trip was **101–106 ms with 2–4 ms jitter** (`broker.emqx.io`, `broker.hivemq.com`); asymmetry on
public internet paths is normally a small fraction of the RTT, so the offset lands inside a few tens of
milliseconds. Re-estimated every 30 s, which also absorbs crystal drift.

**3. Correction by amount, not by seeking.** After a seek the player lands on the nearest keyframe or HLS
segment boundary — the real source of error, and it is **seconds**, not milliseconds. So the loop is
`seek` only when the gap exceeds 1.5 s, `playbackRate 0.98/1.02` for a few seconds when it is 0.3–1.5 s, and
nothing below 300 ms. The rate nudge removes the seek error without a second hitch, which is why the steady
state converges instead of oscillating.

**What distance actually costs.** Nothing in steady state — the offsets and the timestamp arithmetic are the
same whether the two phones are in one room or on different continents. Distance shows up only as **reaction
time**: how long after one person presses pause the other's picture stops.

| Path | RTT through the relay | Pause reaches the other side | Where both stop |
| --- | --- | --- | --- |
| Same room / same city | 5–40 ms | ~immediately | same frame |
| Same country | 20–80 ms | under a tenth of a second | within a keyframe |
| Different continents | 150–350 ms | about a third of a second | within a keyframe |
| Worst case, mobile + congestion | 500 ms+ | half a second | within a keyframe, then rate-corrected |

The last column is the point: because the pause message carries the position **at the moment of the press**,
the other player seeks *there* rather than pausing wherever it happens to be when the message lands. Network
delay changes *when* it stops, not *where* — and the "where" is what people notice.

**The honest limits.** A client that stalls (buffering) or drops frames will be behind until it catches up;
the design pauses it locally, reports "catching up", and rate-corrects, but it cannot make a slow connection
fast. And if the two people are on a speakerphone call, an offset above ~250 ms becomes an audible echo of
the other person's audio — the reason the dead zone is 300 ms and the reason to recommend headphones.

**How we would prove it before claiming it works** (all three are cheap, and none needs a second continent):

1. **Offset spread** — three clients, ten ping/pong rounds each: median offset error under **50 ms**, spread
   under **100 ms**.
2. **Drift** — 30 minutes of playback, log `|follower − target|` every 5 s: **p95 under 300 ms**, worst case
   under 800 ms and corrected within 10 s.
3. **Event accuracy** — pause and seek on each device in turn, compare the playhead at rest on both:
   **under 500 ms apart**.
4. **Long-haul, synthetically** — clamp the transport to 300 ms RTT and 50 ms jitter (a proxy or a
   `netem`-style shaper) and repeat (2) and (3). If the loop holds there, distance is not the variable any
   more; the keyframe granularity is.

And in the UI, do not assert sync — **show** it: a small indicator that reads *in sync*, *0.4 s behind*, or
*catching up*, driven by the same numbers the loop uses. A party where the app admits it is 0.4 s behind is
trustworthy; one that silently drifts is not.

### 4.3 Skipping ±10 s and scrubbing — yes, but they are shared actions

The controls themselves are already designed in `PLAYER-UI-SPEC.md` (P1): **⏮10 / ⏭10** buttons in the player
chrome, and **double-tap left / right** on the video, both on `player.seekBy(±10)`. They do **not exist in
the code yet** — the player still hands the whole control surface to the platform (`nativeControls` is unset,
so the system draws it) and only restores a resume position. So the answer is "yes, and here is exactly how
they must behave once built", not "yes, it already does that".

Inside a party a skip is a **shared seek**, not a local nudge:

- **It publishes an absolute position**, `position = target ± 10` — not a delta. Absolute means two things:
  a follower who is 200 ms behind never accumulates error by skipping, and two people tapping ⏭10 at the
  same moment do not silently produce a +20 s jump for one and +10 s for the other; the newer `seq` wins and
  everyone lands on the same place.
- **It is applied to the room's target, not to your own playhead**, precisely so a skip cannot drag the room
  to wherever your local drift happened to be.
- **Everyone seeks, then the nudge closes the difference.** Each client seeks to the same absolute time but
  lands on *its own* nearest keyframe — and two clients on different qualities can have different GOP
  alignment, so the residue after a skip can be up to a segment. That is the "unreliable" part you expected,
  and it is handled by the same 0.3–1.5 s rate nudge from §4.2: a few seconds of 1.02× and they are back
  together without a second visible hitch.
- **Say who did it.** A short toast — "Sam skipped +10 s" — because a jump nobody acknowledges reads as a
  bug. The same toast covers seek, pause and play.
- **Paused is free roam.** While the room is paused nothing is drifting, so dragging the scrubber locally is
  harmless: the playhead you leave behind is published by *whoever presses play*. That is the one case where
  a seek is genuinely local, and it needs no special mode.

Two consequences worth accepting deliberately:

1. **An accidental ⏭10 yanks everyone.** That is the cost of shared control, and it is socially
   self-correcting (the same person presses ⏮10). If it proves annoying in use, a 3 s "Undo" on the toast is
   cheap — but do not add a local-only skip, because a silent divergence is worse than a shared mistake.
2. **"I want to rewatch that bit" is not a party action.** With shared control there is no private rewind;
   the honest options are to pause (everyone pauses, they scrub, they all resume) or to leave the room and
   watch alone for a while. A **⟲ Catch up** button covers the reverse case — you fell behind and want back
   in sync now — and it is just a seek to the room's target.

---

## 5. The join flow, concretely

```
A taps Play → "Watch together" → the room is created, the player pauses at 12:04
A shares:  "Code AMBER-7Q2K3 · bookreader://party/…?t=724&u=…"

B taps the link (or pastes the code)
B's app: joins the topic, sends hello, receives full state
B resolves the intent locally  →  "Getting it ready…"  →  seeks to 12:04 + elapsed
B's roster shows two people; A's roster shows two people
B lands with a 3 s countdown ("Starting at 12:04 · Cancel") then plays with A
Either presses pause → **both** pause, within 300 ms, and the other sees "Sam paused"
```

If B's resolver fails (a 429, or their network is refused by the CDN): B stays in the room, says *"my side
couldn't reach this one"*, and A keeps watching. **The room never freezes because one person cannot play** —
that is the single most important behaviour, because on different networks it will happen.

---

## 6. Messages (all small JSON, unknown fields ignored so versions can differ)

| Message | Fields | Sent by |
| --- | --- | --- |
| `hello` | `id`, `name?`, `v` | joiner |
| `state` | `intent`, `position`, `playing`, `at`, `seq`, `actor`, `expiresAt` | anyone who changes something, plus every 2 s from the last actor |
| `ping` / `pong` | `t0` / `t0`, `t1`, `t2` | anyone, for clock offset |
| `roster` | `ids[]` | anyone, every 6 s (derived, never edited) |
| `bye` | `id` | leaver |
| `intent` | `intent`, `position: 0` | whoever advances the episode |
| `extend` | `expiresAt`, `seq` | any participant, once, at T-5 min |

`seq` is monotonic per sender: a state is applied only if its `seq` is newer (ties broken by sender id), which
is what makes "B paused, so A pauses" work without either side being authoritative, and keeps a public
broker's out-of-order delivery from making the picture jump backwards. `expiresAt` rides on every state so a
guest can refuse a join before resolving anything.

---

## 7. Security on a public broker, without a server

1. **Topic derivation**: publish to `bookreader/party/v1/<sha256(secret)[:16]>`, not to the code itself. The
   broker sees an opaque string; the code never crosses the wire.
2. **Seal the payloads** (optional, phase 2): encrypt each message with the XSalsa20-Poly1305 primitive
   already ported for VidLink's token (`SOURCE-TRACE.md`), keyed from the same secret. Then the broker
   carries ciphertext, and a stranger who guesses the topic learns nothing. ~80 lines of pure JS, no
   dependency, and the algorithm is already in the repo.
3. **Nothing sensitive on the wire** either way: no titles, no URLs, no file sizes — an `intent` (an id and
   two numbers), a position, a boolean.
4. **Room lifetime** is bounded by emptiness and by a 2 h `expiresAt` from creation (§4.1); there is no
   owner who could end it earlier. A guest who arrives to silence gets *"that party has ended"* plus a
   fresh party from the same intent — the link never becomes permanent.
5. **Broker list with health**, not a constant: `ntfy.sh`'s certificate was expired when measured
   (`WATCH-PARTY.md` §3), so the transport reads a list and demotes what fails — the same rule
   `sources-policy.ts` already implements for providers.

---

## 8. What it adds to the app

| File | Role |
| --- | --- |
| `src/services/party/transport.ts` | MQTT-over-`wss` on React Native's own WebSocket (about 40 lines of packet code, proven in `WATCH-PARTY.md`), broker list + health |
| `src/services/party/room.ts` | create/join, code and passphrase derivation, roster, `seq`, host promotion |
| `src/services/party/sync.ts` | **pure functions**: clock offset from ping/pong, target position, drift decision (`seek` / `rate` / `ignore`), leader election. Testable without a phone |
| `src/components/PartySheet.tsx` | Start / Join, the code, the share button, the roster, "wait for me", host/anyone toggle |
| `src/app/party.tsx` | the deep-link landing route |
| `src/app/videos.tsx` | wire `timeUpdate`, `playingChange`, `statusChange`, `playToEnd` to `sync.ts`; `intent` comes from the URL it already plays |

`sync.ts` is where the feature's quality lives, and it should be the only file with tests:
`targetPosition(state, now, offset)`, `driftAction(current, target)` returning `seek` / `rate` / `ignore`, and `pickHost(roster)`.

---

## 9. Phases

| Phase | Ships | Needs |
| --- | --- | --- |
| **P0** | "Watch together" deep link: A presses play, shares a link, B lands at the same timestamp with a 3 s countdown | nothing — no network, no broker |
| **P1** | The room: code/passphrase, roster, **shared** play/pause/seek with drift correction, "my side couldn't reach it" | the public broker |
| **P2** | The 2 h cap and its extend prompt, sealed payloads, wait-for-me, 3+ people polish | the crypto port |
| **P3** | Optional durability (Firebase/Supabase behind the same interface) if rooms must survive a bad relay | a project + keys |

`expiresAt` is Phase 2 only because a room without it still works; it should not be deferred past the first
release where two devices run for an evening, because until it ships a link is joinable for as long as
anyone happens to be in the topic.

SharePlay is not on this list. If it is ever wanted it becomes a *fourth* entry point into the same room
model, not a foundation.

## 10. Acceptance criteria

1. Two devices, **different networks**, join a room in under 10 s.
2. After 5 minutes of playback, drift is **under 0.5 s** without a visible seek.
3. B pauses → A pauses within **300 ms**, and A is told who paused. Same for play and seek, in both
   directions: control is shared, and the room has no owner to defer to.
4. A guest joining a playing room auto-plays after the countdown; joining a paused room stays paused.
5. One side's resolver failing **does not** pause or desync the other.
6. A third person joining 10 minutes late lands in sync within one second of resolving.
7. Killing the last actor's app hands control to another participant within 30 s; the room keeps playing.
8. With one person left behind, the room still closes itself: 18 s of silence ends it, and a link opened
   after that answers "that party has ended" with the start-a-new-party offer.
9. A room created at T refuses every join at T+2 h, whether or not someone is still connected, unless a
   participant extended it once from the T-5 min prompt.
10. Closing the app leaves the room cleanly (`bye`), and the other side's roster updates within 18 s.
11. No title, URL or account leaves the device unsealed.

## 11. Risks

1. **RN's WebSocket + the `mqtt` subprotocol** is the one unverified link. It has since been proven from a Node
   runtime (which has a spec-compliant `WebSocket`) against `broker.emqx.io`, so the *protocol* is no longer in
   doubt — only the phone's socket is. Check it on a device before shipping; this is the first thing to test and it
   is one button press.
2. **Clock skew** on some devices is large enough that offset re-estimation every 30 s is not optional.
3. **Public-broker abuse** is real; long codes and sealed payloads are the answer, not auth.
4. **Both sides must resolve** — a party is co-watching, not a guarantee that everyone can play.
5. **Battery**: 2 s heartbeats for a two-hour film cost real power; heartbeat only while the player is
   visible and audible, back off to 6 s when nothing has changed. *Built as a flat 2 s heartbeat that fires only
   from the room's current actor, and only while it is playing — the back-off above is still open.*

---

## 12. Can it be added now, without breaking anything?

Yes — **provided it ships dormant and is written as an observer, not a rewrite.** The feature is
additive: a transport, a room state machine and a sheet. Nothing in the resolve path
(`resolvers.ts` → `playback.ts` → `expo-video`) has to change for two people to watch together, because
both sides resolve their own stream from the same intent (§2).

There are exactly four places where "additive" could stop being true, and each has a cheap guard:

| Risk | Why it is real | Guard |
| --- | --- | --- |
| **The player wiring** | The party reads `timeUpdate` and writes `currentTime` / `playbackRate` / `pause()`. That is the same surface playback depends on. | The party only acts **while a room is active**; with no room it subscribes to nothing and writes nothing. One `if (!room) return;` in every handler. |
| **A native dependency** | Any WebRTC/PiP-style module would force a rebuild and could break an existing build. | MQTT over the **built-in `WebSocket`** needs no module at all (§3). If the `mqtt` subprotocol fails on device, the fallback is another `wss://` relay or a JS-only Firebase SDK — still no native code. |
| **The invite link** | A new URL entry point changes launch behaviour; a malformed link must never crash the app. | `parseInvite()` already returns `null` on anything it does not understand (§6), and the handler must fall through to a normal launch. Test it with garbage: `bookreader://party/!!!`. |
| **App Store review** | A visible-but-unusable feature is a rejection risk — a reviewer has no second device, so "Start a party" would appear broken. | Ship it **off**: `PARTY_ENABLED = false` in a constants file, flip it after the reviewer has approved and a second person exists. |

### How a dormant feature gets turned on — three options, and what each costs

**`expo-updates` is not installed in this app**, and `app.json` has no `updates` config or channel. So
"flip the flag over the air" is *not* something that works today — it would first need
`npx expo install expo-updates`, an `updates.url` and a `runtimeVersion`, and **another store build** to
carry them. Worth knowing before planning around it.

| Option | To turn it on later | Cost now |
| --- | --- | --- |
| **A. A remote flag file** (recommended) | edit one JSON file on a URL the app already reads | ~20 lines: fetch on launch, cache it, default to `false` when it cannot be read. No native module, no rebuild, no review |
| **B. EAS Update** | publish a JS bundle; users' apps pull it on next launch | a native dependency, `app.json` config, and a store build *now* to start using it |
| **C. A build-time constant** | a new build and a new review (days) | nothing — but every later attempt at turning it on takes another review |

A remote flag is not "remote config for everything": it is one boolean, read once per launch with a hard
fallback to off, so a network failure can never turn the feature *on* and a dead endpoint can never break
the app.

### And the option people forget: ship it on

Gating is only necessary if the single-user path would look broken. Creating a party, seeing yourself in
the roster, and leaving is a complete flow — it just has nobody to talk to. If that path is clean (no
errors, no empty screens, no spin), the feature can ship **enabled**, and a reviewer who cannot join
someone else's room is no different from a reviewer who cannot receive a message with no one to send one.
The decision is therefore about the solo path's polish, not about review rules.

**What the App Store review actually is**, since it drove the flag advice: Apple reviews each *submitted
build*, usually in a day or two (the first submission longer). A review is per binary, not per user and
not per launch. And nobody ever installs a side-loaded copy to get a new feature — every user keeps the
same App Store app; a flag only decides what that app draws. OTA JS updates, where enabled, arrive inside
that same app.

### You do not need a second person to test most of it

This is the part worth knowing: **the second participant can be a 40-line Node script on the laptop.**
The transport is anonymous MQTT (§3), so any client that publishes to the room topic is indistinguishable
from another phone. A `party-test.mjs` can:

- join a room by code and publish `hello` + heartbeats, so the phone's roster honestly shows two people;
- publish `state` with a chosen `position` and `playing`, so pause/seek propagation and drift correction
  can be watched on a single device;
- go silent on demand, to verify the 18 s presence timeout and the "last one out closes it" rule (§4.1);
- publish a `close`-equivalent expiry to check the join-refusal path.

What genuinely needs the second user is the thing that motivated the feature: two real networks, two
real players, and the feel of it. Everything else — transport, roster, invites, drift maths, expiry,
and the deep link — can be proven before the store release.

### The recommendation

1. Build `transport.ts`, `room.ts` and the sheet now, behind `PARTY_ENABLED = false`.
2. Unit-test `sync.ts` alone: it is pure functions (offset, target, drift, room lifetime), so it needs no
   phone at all.
3. On device, run the Node co-watcher against a room and fix what it exposes.
4. Decide at submit time: ship it on if the solo path is clean, or ship it off behind a remote flag
   (option A) and turn it on once a second person can tap the link.

That way the riskiest work — the player wiring — is written while there is time to test it, and nothing
reaches a reviewer or a user until it has been seen working.

---

## 13. Saved parties on the movies screen, and why play/pause misfires

Two changes, one model change and one bug list. The model change supersedes §4.1's two-hour cap.

### 13.1 A party becomes a saved name, not a session

The room is still ephemeral — it exists while heartbeats arrive and is gone 18 s after the last one. What
changes is what the *device* keeps: the code (which is the invitation), what was being watched, and the
card to draw. Rejoining is then a tap on the shelf, not a code typed from a message.

| | Before (§4.1) | Now |
| --- | --- | --- |
| What survives | nothing, once everyone leaves | a saved entry: code, intent, card |
| Expiry | `createdAt + 2 h`, fixed at creation | **a week without being used**, `lastUsedAt + 7 days` |
| Rejoining | paste the code again | tap the card; the room is reopened from the saved secret |
| Deleting | impossible while someone was in it | anyone who has joined may delete it |

Three consequences worth stating, because they are the difference between a plan and a wish:

- **Reopening needs no server.** The saved code names the topic; opening it starts publishing again, and
  anyone else with the same saved party rejoins the same room. The "room" that died from silence is
  re-created by the first person to tap it.
- **A saved party is per device.** A second person's shelf only shows parties they have joined, because
  there is no directory to ask. That is the same trade as §3's "invites are messages, not accounts".
- **Deleting is two acts, and they can disagree.** Remove it locally, and publish `bye` so the copies
  that are listening go too. Someone who was offline at the moment keeps their card until their own week
  runs out. Nothing can reach them without a server, and inventing one for this alone is not worth it.

The storage mirrors watch progress exactly (`registry.ts`): `localStorage` on web, a JSON file on native,
newest first, expired entries pruned on every read. The shelf is the same `PosterCard` the home screen
already draws, with the intent's title, subtitle and poster, a small "N here" and a Join action; deleting
is a long press or a small ×, and it ends with a confirmation because it is the only destructive action
in the app that touches someone else's evening.

### 13.2 Pause and play misfire for three separate reasons

Reported: web and phone on different networks, random failures, and "when one presses play after pause it
does not start for the other". That is not one bug.

**1. The pause latch outlived the pause.** A play may not start until the room's logical clock has moved
past the last pause (`pauseClock`). The latch was only cleared *after* an early return, so a device whose
intent differed — or that was not ready yet — kept it, and then refused every later play: the drift loop
kept seeking towards a running room while the picture never started. *Fixed in the working tree at the
time of writing: set or clear the latch first, before anything that can return.*

**2. A seek issued in the same tick as `play()` aborted it.** Resuming used to seek to the room's
position and then call play. In the browser, setting `currentTime` starts a seek and a `play()` issued
into it is sometimes dropped, leaving a frozen picture in a running room. The order is now **play first,
correct second** — the drift loop closes a sub-second gap anyway, and a second of being slightly off is
invisible next to a film that will not start. *Also in the working tree.*

**3. The browser refused the play, and nothing said so.** This is the half no one has fixed, and it is
exactly "the web does not start when the phone presses play":

```
node_modules/expo-video/src/VideoPlayer.web.tsx:312
    play(): void {
      ...
      video.play();        // ← the returned promise is discarded
    }
```

Browsers block `play()` with sound unless the page has had a user gesture (autoplay policy). `expo-video`
throws the rejection away, so a party-initiated play on a tab that has been idle simply does nothing — no
error, no event, no clue. Two honest fixes, and they can coexist:

- **Ask for the tap.** After a party-initiated play, check `player.playing` ~500 ms later; if it is still
  false while the room says playing, raise a *"Tap to play with sound"* affordance over the video. Its
  press calls `play()` inside the gesture, where the browser allows it. This is the only version that
  keeps sound without surprising anyone.
- **Take the mute.** Muted playback is always allowed, so a party play on web may start muted and unmute
  on the next interaction. Smoother, but a silent film that starts by itself is its own kind of broken.

Either way the *room* keeps running while the tab waits for its tap: the drift loop will seek it into
place once it finally plays, and it should show "waiting for a tap" rather than "in sync", because that
is the truth.

**What was built for it (all three in `useParty.ts`, 2026-12-18):**

- **A pause is a frame, not an approximation.** Applying a pause seeks to the room's position whenever it is
  more than 0.25 s away (`PAUSE_ALIGN_SEC`, the same dead zone `inSync` uses), and a paused state that arrives
  while this side is already paused is aligned too — two people may have stopped at different frames, and
  the room names the pauser's.
- **A refused play is detected, not assumed.** A browser refuses `play()` without a gesture and reports no
  error. After asking for four seconds with nothing starting (`BLOCKED_AFTER_MS`), the hook marks the play
  blocked and stops asking; the screen shows "Tap to play", whose press calls `tapToPlay()` **inside** the
  gesture. The screen also no longer starts a deferred `wantPlay` on `readyToPlay` while the room is paused
  (`roomPlaying`) — a pause arriving mid-load used to let the stream auto-play the moment it became ready.
- **A frozen playhead is not chased with seeks.** The web player can report `playing` after a source swap when
  the browser then refused to start it; the drift loop now treats "claims playing, position did not advance"
  as stalled and asks for a play (idempotent) instead of seeking (which is what made the web side skip
  forward while never playing). The loop's local-action detection likewise ignores an unbacked `playing`
  flip so it cannot be published to the room as a play.
