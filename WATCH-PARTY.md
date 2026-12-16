# Watch party: two networks, no server of ours

Answer: **yes, and there are three designs that need no server you run** — plus the FaceTime one, which
exists but is Apple-only and means something narrower than it sounds. Everything below was measured today,
not assumed.

> **Status: P0 and P1 are built.** The transport in §3 and the protocol in §4 live in `src/services/party/`
> (`mqtt.ts`, `transport.ts`, `room.ts`, `useParty.ts`), with the arithmetic in `sync.ts`. What remains unproven is
> the one thing §8.1 flagged: **React Native's `WebSocket` carrying the `mqtt` subprotocol on a device.** The round
> trip has been exercised from Node against `broker.emqx.io` — two rooms, real state, real clock offset — which is
> the packet code and the protocol, not the phone's socket.

---

## 1. The FaceTime answer first, because it is the one with a catch

"Through FaceTime" in practice means **SharePlay**, i.e. Apple's `GroupActivities` framework. What that gives
you:

- a shared `GroupSession` that Apple relays for you (no server of yours),
- automatic membership: whoever is in the FaceTime call and has your app gets the session,
- synchronised playback events, and the system UI to start it.

What it does **not** give you:

- **the call's audio or video.** SharePlay shares your *activity*, not the FaceTime stream; the app has no
  access to the call's media at all. The two people still talk through FaceTime; the app only syncs the
  video.
- **Android, or a non-FaceTime path.** It is iOS/tvOS only, and the person must be in a FaceTime call.
- **anything without a native build.** `GroupActivities` is Swift. Expo has no module for it; the community
  wrappers ([`react-native-shareplay`](https://github.com/popshoplive/react-native-shareplay),
  [`react-native-ios-shareplay`](https://www.npmjs.com/package/react-native-ios-shareplay)) are native
  modules needing a dev build and the Group Activities entitlement. It cannot ship as a JS change.

So: SharePlay is the *best* experience for two iPhone users, and the *most* expensive to build. It should be
the last phase, not the first.

---

## 2. The load-bearing measurement: same file, different URL

A watch party only works if both sides are playing the same thing. Measured on Red Dwarf S1E6, resolving
twice, three seconds apart:

```
A: 720p size=251878356  https://bcdn4.hakunaymatata.com/resource/761a1de7…mp4?sign=…
B: 720p size=251878356  https://bcdn4.hakunaymatata.com/resource/761a1de7…mp4?sign=…
same resource id: True · same size: True · same duration: True
```

**Both sides get the same file.** But the design rule is still: **sync the intent, never the URL.**

- signed URLs carry a `TTL: 3600` (`SOURCE-TRACE.md`), so a URL sent at the start is dead an hour later;
- the CDN host varies between resolutions (`bcdn`, `bcdn4`, `bcdnxw`) even for the same resource;
- each person should pick the quality *their* connection can hold — 480p on one side and 2160p on the other
  is fine, because it is the same content.

So the wire protocol carries **`{ tmdbId, kind, season, episode, position, playing }`** and each client
resolves locally, exactly as `CARD-TO-PLAYBACK.md` describes. That also means the app never redistributes a
stream — each person plays from their own resolution. Nothing is proxied; there is no server in the media
path.

---

## 3. Transports that need no server of yours

| Transport | Needs a server? | Needs keys? | Expo Go? | Verified today |
| --- | --- | --- | --- | --- |
| **MQTT over WSS, public broker** | no | no | **yes** (plain `WebSocket`) | **round-trip proven**, both brokers |
| **ntfy.sh** (HTTP publish + WS subscribe) | no | no | yes | **certificate expired today** |
| **Firebase RTDB / Supabase Realtime** | no (hosted) | yes (project keys) | yes (JS SDK) | not tested here |
| **PeerJS / Trystero (WebRTC)** | signalling only | no | **no** — needs `react-native-webrtc` | not tested |
| **SharePlay** | Apple relays it | Apple entitlement | **no** — native module | not tested |
| **Deep link / clipboard** | no | no | yes | trivial |

### The one I'd start with: a public MQTT broker

Anonymous connect, subscribe and publish all worked on both brokers, with a ~40-line raw MQTT
implementation (no library):

```
broker.emqx.io:8883    CONNECT -> 20020000 (accepted)  SUBSCRIBE -> 9003  payload received ✔
broker.hivemq.com:1883 CONNECT -> 20020000 (accepted)  SUBSCRIBE -> 9003  payload received ✔
```

For the app that is `new WebSocket('wss://broker.emqx.io:8084/mqtt', 'mqtt')` and the same handful of packets
— React Native's built-in WebSocket, no native module, no dependency, works in Expo Go. Topics are free-
form: `bookreader/party/<room-code>/state`.

Two consequences to design for:

- **The broker is public and unauthenticated.** Anyone who guesses the room code can read the room. Use a
  long random code (~12 chars base32), send **only numbers and ids** (never titles, never a URL), and accept
  that a determined stranger could join. If that is not acceptable, the same protocol runs over Firebase or
  Supabase with rules.
- **Public brokers come and go**, which is exactly the lesson of `SOURCE-ROTATION.md`: treat the broker as a
  *list* with health, not a constant. `ntfy.sh` having an expired certificate today is the argument.

---

## 4. The sync protocol (this is what makes it feel like a party)

Roles: one **leader** (whoever pressed play first), everyone else a **follower**. Anyone can become leader by
pressing play/pause/seek; last action wins.

1. **Join.** Follower subscribes, publishes `{type:"hello"}`; leader replies with a full state
   `{tmdbId, s, e, position, playing, sentAtLeaderClock, seq}`. Follower seeks to it.
2. **Clock offset.** Three `ping`/`pong` rounds; `offset = median(t1 + (t2 - t1)/2 - localNow)`. Do this once
   at join, and refresh every 30 s — phone clocks drift and some devices have coarse clocks.
3. **Heartbeat.** Every 2 s while playing: `{position, playing, sentAt, seq}`.
4. **Target.** Follower computes
   `target = position + (now + offset - sentAt)` and compares to its `player.currentTime`.
5. **Correct by amount, not always by seeking** (this is the detail that makes it watchable):
   - `|drift| > 1.5 s` → `player.currentTime = target` (a real seek; it costs a buffer hiccup);
   - `0.3 s < |drift| ≤ 1.5 s` → nudge `player.playbackRate` to 1.02 or 0.98 for a few seconds, then back to
     1.0 — invisible, no hitch;
   - `|drift| ≤ 0.3 s` → do nothing.
6. **Buffering.** `statusChange` away from `readyToPlay`, or `bufferedPosition` stuck behind `currentTime`
   → publish `{stalled:true}` and pause locally. Leader paused-on-stall means everyone waits; a follower
   stalled is the case for a **"wait for me"** toggle (off by default, because being paused by someone
   else's Wi-Fi is worse than being 3 s behind).
7. **Episode end.** Leader's `playToEnd` publishes `{type:"next"}` with season/episode+1; each side resolves
   it locally (`CARD-TO-PLAYBACK.md`) and both seek to 0. If one side cannot resolve it, it says so and
   drops out of sync rather than pretending.
8. **Late join / rejoin.** No history needed: the full state is one message, and a `seq` number lets a
   follower ignore stale heartbeats that arrive out of order on a public broker.

`expo-video` already exposes every primitive this needs (SDK 58, per `PLAYER-UI-SPEC.md`):
`timeUpdateEventInterval = 0.5` + the `timeUpdate` event, `playingChange`, `statusChange`, settable
`currentTime`, `playbackRate` with `preservesPitch`, and `bufferedPosition`.

---

## 5. What can still go wrong, and what the UI says

| Failure | What happens | What to say |
| --- | --- | --- |
| One side's resolver refuses (429/geo) | one person has a video, the other does not | *"Your side couldn't reach this one — keep watching, I'll catch up"*; do not freeze the party |
| Different qualities | no problem; the protocol never compares URLs | — |
| Bad clock | drift grows between heartbeats | re-estimate offset every 30 s; the 0.3 s dead zone absorbs the rest |
| Relay dies | messages stop | detect by missed heartbeats (3 s), show *"reconnecting"*, try the next broker in the list |
| Someone is on a phone call / app backgrounded | their player pauses | `statusChange` → publish paused; the party continues, they re-sync on return |
| Room code guessed | a stranger could watch the state stream | long code, numbers only, and a "close room" that rotates the code |

---

## 6. Three phases, cheapest first

**P0 — loose sync, no infrastructure at all (a day).** *Built.*
A "Share this moment" action that produces a deep link `?room=<code>&t=<seconds>&tmdb=<id>&s=&e=`. Either
side opens it, the app seeks to `t` **at the moment they press play**, then normal playback. No realtime
channel, no broker, no accounts; the two are within a few seconds by construction. This is also the fallback
when a broker is unreachable, so it is not wasted work.

**P1 — the room (verified transport).** *Built.*
`party.ts`: `createRoom()`, `joinRoom(code)`, `publish(state)`, `onState(cb)`, with the §4 protocol, over
`wss://` MQTT with a broker list. UI: a room code, a share sheet, and four buttons (Play/Pause, seek ±10,
"wait for me", leave). Nothing native.

The "wait for me" toggle and the ±10 buttons are **not** built: the player has no custom chrome yet
(`PLAYER-UI-SPEC.md` P1), and a skip is published as an absolute position by the same path a seek uses, so the
shared-control behaviour exists even though the button does not.

**P2 — durability.** *Partly built.*
If rooms must survive a flaky broker, move the same messages to Firebase RTDB or Supabase (both JS-only,
both free-tier) behind the same `party.ts` interface — the protocol does not change. The 2 h cap and its
one-shot extension are in; sealed payloads are not.

**P3 — SharePlay.**
Only if both users are on iPhone and the experience matters enough to take a native module, a rebuild and
an Apple entitlement. Reuse the same protocol: `GroupSession` messages carry exactly the §4 fields.

---

## 7. What I would not build

- **A server of your own.** The whole point of §3 is that none is needed; a public broker covers P1 and a
  hosted database covers P2.
- **Sending the stream URL.** It expires, may be host-specific and quality-specific, and sending it would
  make the app a redistribution path instead of two people watching the same title.
- **A perfectly locked picture.** Frame-accurate sync is not achievable over a public relay and not needed;
  300 ms of drift is invisible, and 3 s behind is fine if the alternative is pausing constantly.

---

## 8. Gaps and open questions

1. **Nothing here was tested in React Native** — the MQTT round trip was raw sockets from desktop Python.
   RN's WebSocket supports the `mqtt` subprotocol, but that needs one on-device check before P1 starts.
2. **Public brokers are shared infrastructure.** Anonymous publish means anyone can spam a topic; a room
   code namespace plus "ignore malformed messages" is the mitigation, not auth.
3. **Both sides need a working resolver.** If one person's network is refused by the CDN, no sync protocol
   can fix it — the party should degrade to co-watching rather than pretending to be synchronised.
4. **SharePlay's real cost is the entitlement and the rebuild**, plus it only ever covers Apple users; the
   decision to build it is a product one, not a technical one.
5. **Battery and clock**: a 2 s heartbeat over a phone's radio for two hours is a real cost; consider 5 s
   when the party is quiet and 2 s after any action.
