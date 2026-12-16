# Handoff

Two features live in this app and they are deliberately separate: a **book reader** (the home screen) and
**Movies & TV** (a screen of its own, reached from the home, sharing nothing with the reader but the app
shell). Read the section for whichever you are touching.

---

## Books: LibGen is the only shadow source, and it works

**Anna's Archive is gone** — do not re-add it. Its 8 services, the unreachable `/book-search` stack (8 more
files) and `plans/annas-archive-plan.md` were deleted on 2026-12-13; `grep -ri anna src/` must stay empty.

**One implementation of LibGen lives in `src/services/libgen.ts`** (search, 9-column table parsing, mirror
health, and the download chain). `src/app/index.tsx` only maps a row to a `SearchResult`.

- Working mirrors, measured: **`libgen.la`, `libgen.vg`**. `libgen.is/.rs/.st` are one dead host;
  `.li/.bz` refuse; `.gs/.pm` no longer resolve. The list is a seed — `libgenMirrorList()` reorders it by
  health (10 min after a network failure, 24 h after a 404 on search).
- **`/get.php?md5=` is an HTML landing page, not a file.** The chain is
  `/get.php?md5=` → the relative `get.php?md5=…&key=…` anchor → `206` → redirect to `cdnN.booksdl.lc`.
  `ALLOWED_HOSTS` must keep `booksdl.lc` or the download is refused as an unexpected address.
- Live check: `searchLibgenRows()` returns 26 rows with author/year/size/format, and a resolved download
  answers `206` with `PK\x03\x04` (EPUB).

The books home is **books only**: wordmark, then Open a file · Library · Find books · Movies & TV. There is
no recents list and no video content of any kind on it — keep it that way.

---

## Movies & TV: how it works now

**Frontsideo is deleted, and it is a dead end — do not rebuild it.** The whole site-scraping layer is gone:
`fmhyWebView.tsx` (the hidden browser, the capture pipeline, the server sweep), `fmhySources.ts`,
`fmhyScrapeScripts.ts`, `fmhy.ts`, and `fmhy-extractor/` with its Python miner. Roughly 200 KB of code was
replaced by 4 KB of `playback.ts`. The reason is measured, not aesthetic: every "streaming site" is a skin
over one catalogue, so searching the sites added a search box and nothing else. `SOURCE-TRACE.md` is the
proof of that, and of the two resolvers that replace them.

### The four directories (one search bar, dropdown at its end)

| Directory | Key | What it does |
| --- | --- | --- |
| **TMDB** (default) | `tmdb` | Keyless TMDB mirror: search, cards, posters, descriptions, **every episode** |
| Live channels | `live` | iptv-org's 18,933-stream list, filtered client-side |
| Internet Archive | `archive` | advancedsearch, curated collections first then the whole of `mediatype:movies` |
| Wikimedia Commons | `commons` | the flat file list |

**TMDB is `db.wecollege.net/3`** — a TMDB-compatible mirror with no key and no login (`SOURCE-API-LIST.md`).
`src/services/videoSearch/tmdb.ts` wraps it and falls back to a borrowed API key if the mirror ever stops
answering. It is a third-party mirror: unpromised, and a key of our own swaps in one constant.

### The home screen: six shelves

`src/services/decks.ts`. Popular shows, popular films, then four genre shelves (comedy, sci-fi & fantasy,
crime & thriller, animation) — twenty posters each, each with its own ⟳ that cycles or refetches *that*
shelf only. Two traps that cost a run each:

- TMDB's discover endpoint is **`/discover/tv`**, not `/tv/discover`. Wrong order returns nothing, silently.
- Genre id spaces differ between shows and films: sci-fi is `10765` on television and `878` in film, so a
  genre shelf states the kind it browses.

### Playback

`src/services/videoSearch/playback.ts` → `sources.ts` (the registry) → `resolvers.ts` (the protocols).

An episode URL carries its own TMDB id and episode number (`vidlink.pro/tv/<id>/<s>/<e>`), so resolution is
two or three plain fetches and **no browser**:

```
VixSrc  /api/tv/<id>/<s>/<e> → embed → window.streams → playlist + token   (HLS, films and TV)
VidLink /api/b/tv/<token>/<s>/<e>?multiLang=1 → qualities{url,size,duration} (MP4, TV)
```

- **Every 4xx is definitive, 429 included** — that exception was tried and live testing disproved it.
  `sources-policy.ts` holds the quarantine rules; 18 assertions cover them.
- A provider that answers while its CDN refuses the player is `ok-no-bytes`: a network refusal, never a dead
  provider.
- **`contentType: 'hls'` must be set for playlist URLs.** The vixsrc playlists have no `.m3u8` extension;
  without it the platform exposes no audio or subtitle track lists at all.
- **English audio** is selected from `player.availableAudioTracks` once per stream; if tracks exist and none
  is English, a pop-up says which language it does offer. No tracks declared → say nothing.

### Playback settings (and why they are not in the player)

`src/components/VideoSettingsSheet.tsx`, opened by the **⚙ in the screen header**. It holds two switches: picture
in picture / background playback, and autoplay-the-next-episode. They used to sit in the row under the video, which
had grown to three controls over the picture — a setting is set once and then never touched, so it does not belong
where a thumb passes while watching. That row now carries only the party control.

**Background playback and PiP are one switch**, because the reason to keep a film running when you leave the app is
to keep watching it in the system's floating window; splitting them offers a state nobody wants. It is **on by
default** (`loadVideoPrefs`), and `video-prefs.json` carries a `version` so the earlier `false` default is migrated
once — a `false` saved from now on is a real choice and is left alone.

Two details that matter on a device: `startsPictureInPictureAutomatically` is **iOS and Android 12+ only**, and the
native side comes from the expo-video plugin flags in `app.json` (`supportsBackgroundPlayback`,
`supportsPictureInPicture`), which is why it is silent in plain Expo Go.

### The web build (Windows), and the one thing it cannot do

`npx expo export --platform web` → `dist/`, then `npx expo serve` (which hosts `dist/` on 8081; it errors with
"Run `npx expo export` first" if the folder is missing). For development, `npx expo start --web`.

**Catalogue playback does not work in a browser, and cannot be fixed here.** Measured, not assumed — the JSON APIs
answer with no `Access-Control-Allow-Origin` at all:

| Host | CORS header |
| --- | --- |
| `enc-dec.app` (the vidlink token) | `*` |
| **`vidlink.pro`** | **none** |
| **`vixsrc.to`** | **none** |
| `db.wecollege.net` (TMDB mirror) | `*` |
| `archive.org` | `*` |
| `iptv-org` | `*` |
| `commons.wikimedia.org` | none (needs `origin=*`) |

So a browser is *required* to refuse the read, and their CDNs additionally want a `Referer` — a forbidden header a
page cannot set. **Without help, what works on Windows is TMDB browsing and search, Internet Archive, and Live
channels.**

There is one way to get the catalogue playing, and it is deliberately outside the app: **`tools/web-proxy/`**, a
zero-dependency Node proxy with its own README. It imports the app's own `resolvers.ts` (which has no imports, so Node
can load it), resolves server-side, and rewrites the stream through itself with the headers a browser cannot send.

```bash
node --experimental-strip-types tools/web-proxy/server.ts
npx expo start --web
```

**No environment variable.** The web build assumes `http://localhost:8090` and proves it by asking; with nothing
listening the request fails, the app falls back to its old behaviour, and the screen says the proxy did not answer.
The variable *was* required in the first version and that was a mistake: `EXPO_PUBLIC_*` is inlined at build time, so
"did this build get the variable?" became an invisible difference between two identical-looking builds, and the
failure was reported as a CORS problem. Overrides remain for a taken port: `EXPO_PUBLIC_STREAM_PROXY` at build time,
or `?proxy=http://host:port` in the page URL.

`src/services/videoSearch/webProxy.ts` is the only app-side join: `webProxyBase` is empty off web, so a phone build
never has a proxy in its path. Verified end to end against live providers — a master playlist rewrites its variants
(→ `/playlist`), a variant rewrites its 930 segments (→ `/media`), and a segment answers `206 Partial Content` with
`Content-Range`, so seeking works. Also verified that a web bundle built with **no** environment variable still
contains the default and no runtime `process.env` reference.

Two traps found while building it, both worth keeping: **vixsrc's nested variant playlists have no `.m3u8` extension**
(`/playlist/629736?type=video&rendition=720p`), so classifying by extension sends them to the byte-streaming route and
their segments then hit the CDN unproxied — the shared rule is `isPlaylistUrl`, a copy of `isPlaylist` in
`sources.ts`; and `#EXT-X-KEY`/`#EXT-X-MAP` carry `URI="…"` attributes that need rewriting just as much as the bare
segments do.

**The web needs its own player, not a patch.** `expo-video`'s web implementation assigns `source.uri` to a `<video>`
and stops: no HLS, no headers, and no loader hook to add one. That is useless for this catalogue, because VixSrc
answers with HLS for **episodes as well as films** (measured: TMDB 1399 S1E1 falls through VidLink and comes back as
HLS) and neither Edge nor Chrome decodes HLS. So the web build has a player of its own:

| File | Role |
| --- | --- |
| `services/videoSearch/webPlayer.ts` | `WebPlayer`: an HTMLVideoElement + `hls.js`, shaped like expo-video's player — `currentTime`, `play`, `pause`, `playing`, `playbackRate`, `duration`, and `statusChange`/`timeUpdate`/`playingChange` events. `addListener` is all `useEventListener` needs |
| `services/videoSearch/usePlayer.ts` / `.web.ts` | One name for "give me a player": expo-video's hook on a phone, `WebPlayer` in a browser |
| `components/VideoStage.tsx` / `.web.tsx` | One name for "draw it": a `VideoView` on a phone, a real `<video>` (handed to the player by ref) in a browser |

`videos.tsx` does not branch on platform anywhere: it asks for a player and a stage. The party's drift loop needed no
changes at all, because it already talked to the player through `position()`/`playing()`/`seek()`/`setRate()`.

Three browser details that are easy to get wrong and are handled: a `currentTime` set before metadata **throws or is
dropped** (it is queued and applied on `loadedmetadata`, or a party guest silently loses their seek); `readyToPlay` is
**not** fired on `MANIFEST_PARSED`, because a parsed manifest has no seekable range and the screen would spend its one
resume seek on an element that cannot take it; and hls.js fetches with XHR, so the proxy's CORS headers matter for the
media as well as the API.

**`hls.js` is web-only and provably absent from the phone build.** Verified by exporting both: the iOS `.hbc` contains
zero `MANIFEST_PARSED` / `hls.js` / `ErrorTypes` markers while still containing the app's own strings, and the web
bundle contains them. That is the whole reason for the platform-split files rather than a `Platform.OS` check.

Because `Alert.alert` is an empty function under react-native-web, failures used to be completely silent — the
"no provider answered" path showed nothing and read as a dead button. `playError` is an inline block now, and it names
**which** link failed: no proxy configured, proxy unreachable, proxy refused, or no provider — four different fixes,
and the old wording blamed CORS for all of them.

**The trap that cost an afternoon: a modal belongs to the screen, not to a tab.** `VideoSettingsSheet`, `PartySheet`
and the season picker are rendered at the root of `videos.tsx`, *after* the `showingItem ? … : …` branch. They were
originally inside the search branch, which is only rendered when no item is open — so the moment somebody opened a
show or started an episode, the sheets stopped existing, the buttons still flipped their state, and nothing appeared.
That is what "the party button works on the main page but not while watching" was.

And on iOS: **do not dismiss a modal and present the share sheet in the same tick.** One controller is still
animating out while the other is asked to present, and it fails by doing nothing. The party shares over the open
sheet instead.

### Seasons

`rows` in `videos.tsx` is built from `item.episodes` filtered by `seasonFilter` (`null` = all), and the per-season
headings are suppressed while a single season is shown, because they would be one heading for the whole list. The
picker appears only when `seasons.length > 1`. A `null` season is a real group — archive films split into parts, a
Commons recording — so `seasonLabel` calls it *Extras* rather than "Season null".

The row under the video is one line: **episode · Watch together · Next: …**. The party control sits between them
because that is the sentence a person reads, and because it must not live inside the video element: the stage
disappears whenever the stream cannot start, and a control that vanishes with the picture is unreachable exactly when
it is wanted.

### Watch party

**Play and pause are universal, and there is no separate party transport control.** The platform's own pause button is
the party's pause button: `playingChange` publishes the frame the player stopped on as a deliberate act, and every other
device seeks to that position and stops there — applied immediately on arrival, not on the next one-second tick, so the
delay is the network's rather than ours. The earlier design had a second "Pause everyone" button; it was redundant
once a pause landed everyone on the room's position, and two pause controls in one player is worse than one.

Two consequences worth knowing, both deliberate:

- **An interruption pauses the room.** A phone call, backgrounding or a yanked headphone pauses that device, which is
  published like any other pause. `WATCH-PARTY-INVITES.md` §5 originally wanted the room to carry on without them;
  "play and pause always apply to everyone" is the other choice, and it is the one made here. `keepParty` on
  `stopPlaying` is what stops a *failure* from being treated as a person leaving.
- **A seek made while paused is only shared when play is pressed**, which is the spec's rule (§4.3): the room adopts the
  playhead of whoever presses play, so scrubbing to find a scene is free and does not drag everyone.

**Ordering is a logical clock, not a sequence number.** `room.ts` carries a Lamport counter (`l` on every state) that
advances **only on a deliberate act** — play, pause, seek, episode change — and is repeated unchanged by the two-second
heartbeat. A state whose counter is lower than ours was decided before our last action and is dropped; equal counters
are broken by the higher participant id, identically on both sides.

This is not decoration. `seq` is per sender, so it cannot order two devices, and without a cross-device rule the party
**undid its own pauses**: press pause, and the leader's heartbeat from a moment earlier ("playing: true") lands a
fraction of a second later, wins on arrival, and the drift loop dutifully starts the video again with nobody touching
anything. A wall-clock comparison was tried first and rejected — it needs a synchronised clock, and a device whose
clock runs behind would then ignore the room entirely. A peer that sends **no** counter (an older build) is taken at
face value, so a phone that has not been rebuilt still parties with a browser that has.

Also fixed while chasing that: a message this device refuses must not consume the sender's `seq`, or that sender's next
message is dropped as "out of order" for a reason that has nothing to do with order. The logical clock is checked
*before* `accept` for exactly this reason.

`src/services/party/` — a real room, not just a link. Six files, and the split is the whole design:

| File | What it is |
| --- | --- |
| `sync.ts` | Pure functions, no imports: room codes, the invitation, NTP clock offset, `targetPosition`, `driftAction`, room lifetime. **Runs under plain node** |
| `sha256.ts` | SHA-256 in ~90 lines, because `expo-crypto` is not installed and the topic is derived from the secret (§7.1) |
| `mqtt.ts` | MQTT 3.1.1 written by hand over React Native's own `WebSocket`: CONNECT, SUBSCRIBE, PUBLISH QoS 0, PINGREQ. No dependency, no native module |
| `transport.ts` | The broker **list with health**, same rule as `sources-policy.ts`: a failure demotes, a success restores |
| `room.ts` | The state machine: no owner, shared control, `seq` per sender, roster from presence, 18 s timeout, 2 h cap, one extension |
| `useParty.ts` | The seam §12 warns about: the player-bound 1 Hz loop, suppression windows, local-action detection |

The UI is `src/components/PartySheet.tsx` (start / join / code / roster / status / leave). "Watch together" in the
player chrome opens it; the `Party` control in the screen's top-right corner opens it too, which is what makes a code
read out loud usable on a phone that has not started a video. The landing route is `src/app/party/[code].tsx`.

**Verified from Node against the real broker** (two `PartyRoom`s, `broker.emqx.io`): both reach `live`, the host's
intent arrives intact, the clock offset lands at −2 ms, the roster shows two, a pause from the host reaches the guest
with its position, and a playing target advances with the clock. The packet codec is byte-exact MQTT 3.1.1 and its
framing survives split and merged WebSocket frames.

**Still unverified: React Native's `WebSocket` with the `mqtt` subprotocol on a device** — the one link
`WATCH-PARTY-INVITES.md` §11.1 flags. The round trip is proven from Node, not from a phone.

Four P0 defects were repaired on the way in, and each one was a reason two phones could land on the same episode and
never converge:

1. **`sentAt` was dropped.** The link carried it; `[code].tsx` forwarded only `t`, so the guest started at the
   sender's timestamp *as of sending* and stayed that far behind forever. Now `t + (now − sentAt)` when the sender was
   playing.
2. **The host never paused.** `WATCH-PARTY.md` §6 said the player pauses when the room is created. It did not, so the
   host kept rolling while the message travelled.
3. **`playing` was not in the payload**, so a guest auto-played into a paused room. It is in the invite now, and
   `startPaused` carries it as far as the player's first `readyToPlay`.
4. **`playEpisode` overwrote the party's seek** with the watch-history resume position, because the remembered
   position was applied after the caller had parked one. It takes `forcePositionSec` now and the asked-for position
   wins.

Also fixed: `normaliseCode` used to **truncate** to twelve characters, so a thirteen-character code became a
*different valid room* and a misread character dropped a person somewhere nobody else was. Too long is refused now.

Two more traps this code already avoids, worth not re-introducing: a host that clears its seed **before** publishing
it publishes nothing at all (`publishState` asks `currentIntent()`, and the seed is the only answer until the state
exists), and `noteLocal` **must** honour the suppression window or every remote-driven pause is echoed back and the
room argues with itself.

Not built: sealed payloads (§7.2), the universal link, the QR code, SharePlay. A party is anonymous — anyone with the
code can read the room, which is the documented trade of a public broker (§7).

### Downloads

`archiveVideo.ts` downloads direct files. A catalogue episode has no file until a provider answers, so its
Download button resolves first — asking for **`preferFile`**, because the best playback answer is often an
HLS playlist and a playlist is not a file. When nobody offers one, the person is told instead of being handed
a `.m3u8`. Downloads carry headers, because some CDNs require a referer.

### Appearance

`src/constants/videoTheme.ts` — **Nocturne** (dark) and **Matinee** (light) with four surface levels, one
amber accent, a real `hairline` token and computed contrast. `videos.tsx` reads `vt.*` everywhere and
`theme.*` nowhere: the Videos area must not inherit the reader's beige, because a paper colour mutes a poster.
`THEME-SPEC.md` has the reasoning; P0 is built, the gradients/glass/wash phases are not.

### Navigation

A `⌂` button in the **top-left of every page**, and it always means Home, never back. Inside a video item
that corner becomes `‹ Results`. A bottom tab bar existed briefly and was removed; the home's `Movies & TV`
button is the way in from books.

---

## Specs in this repo, and their status

| Doc | Status |
| --- | --- |
| `THEME-SPEC.md` | **P0 built** (tokens + migration). P1 gradients, P2 glass, P3 wash/grain open |
| `PLAYER-UI-SPEC.md` | **P0 built** (episode cards with stills, dates, overviews). Custom controls, thumbnails, cinema mode open |
| `VIDEOS-HOME-SPEC.md` | Deck pool and the dropdown are built; the `PosterCard` component is inline instead |
| `SOURCE-TRACE.md` | Proof that the sites are one catalogue, and the two browserless resolvers. **Implemented** |
| `SOURCE-CATALOGUE.md` | MovieBox/Vix protocol notes. MovieBox went with frontsideo; Vix is live through vixsrc |
| `SOURCE-ROTATION.md` | The registry and its quarantine rules. **Implemented** in `sources-policy.ts` |
| `SOURCE-API-LIST.md` | Where the keyless TMDB mirror came from. **Implemented** in `tmdb.ts` |
| `SOURCE-LIVE.md` | Live TV. **Implemented** in `live.ts` |
| `BOOKS-AUDIT.md` | Book-reader survey **and its fix**: LibGen mirrors/parsing/download chain corrected, Anna's Archive and the dead `/book-search` stack deleted (commit `4b2ecaf`) |
| `TITLE-CARDS.md` | Per-service top-show cards, metadata only: JustWatch `popularTitles` + the TMDB mirror's `discover` by provider/genre/region. **Not implemented** |
| `CARD-TO-PLAYBACK.md` | How a card becomes a stream: TMDB cards already carry the id (10/10 resolved), JustWatch cards need one title+year lookup (3/3), shows→vidlink and films→vixsrc, and a shelf must never resolve eagerly (a burst earns 429). **Not implemented** |
| `TITLE-CARDS-SERVICES.md` | The finished service list: codes come from JustWatch's own `packages(country)` catalogue (353 US, 162 GB, 80 AU…), with 42 services verified by querying them, the regional set, the TMDB fallback for Freevee/Crackle, and corrections to the tier codes (`ppp`/`ppe`, `pct` vs `pcp`). **Not implemented** |
| `WATCH-PARTY.md` | Two people on different networks, same video, no server of ours: anonymous MQTT over `wss://` proven round-trip (emqx/hivemq), the leader/follower protocol with clock offset and rate-nudge drift correction. **Implemented** — transport, room and drift loop. SharePlay deliberately not built (§6 P3) |
| `WATCH-PARTY-INVITES.md` | The party as a foundation: no SharePlay, `resolveStream(pageUrl)` as the shared intent, the invite mechanisms (room code + share sheet, deep link with the timestamp, QR), multi-party rules. **P0 and P1 implemented**; the code is now a real way in, and joining by code works. QR and sealed payloads open |

## What only a device can verify

- **Whether React Native's `WebSocket` accepts the `mqtt` subprotocol** — the party's one unproven link. The packet
  code and the room are proven from Node against `broker.emqx.io`; the phone's socket is not. If a party never leaves
  "Connecting", this is why, and `npm/…/mqtt.ts` logs the reason it gave up (`[party] broker failed: …`).
- Whether `player.playing` stays true through a rebuffer on the platform in question. The party skips detection while
  the player reports `loading`, so a stall should not be published as a pause — but that assumption is untested, and
  the symptom would be "everything paused when one person's Wi-Fi hiccuped".
- Whether `playbackRate` 0.98/1.02 is genuinely inaudible with `preservesPitch`, which is what makes the rate nudge
  preferrable to a seek.
- Whether the phone's address is served by the VixSrc CDN (it 403s from the dev machine after a mining run).
- Whether VidLink's `bcdn*` edges serve the phone — they answer 426/429 to everything tried so far.
- The audio track list a given provider exposes, and therefore whether the English selection has anything to
  choose from.

## Testing recipe

```bash
npx tsc --noEmit                                 # must be 0 errors
npx expo lint                                    # one long-standing VideoPrefs {} warning is expected
node --experimental-strip-types <scratch>.mjs    # resolvers/decks/policy are importable outside RN
```

The pure modules (`resolvers.ts`, `sources-policy.ts`, `tmdb.ts`) import nothing from Expo, so they can be
exercised with plain `node`. `decks.ts` used to be among them; it now reaches the provider list through
`videoSearch/services.ts`, so it needs the app — probe the same endpoints by hand instead. `sources.ts`,
`playback.ts` and `archiveVideo.ts` use extensionless imports for Metro and cannot be loaded by node directly.

## Gaps worth knowing

- The **embed player is extracted, not deleted**: `src/components/EmbedPlayer.tsx` (231 lines) owns the
  probe protocol, the captcha await-and-resume loop and the source cycling. It is dormant — the resolvers
  answer with stream URLs, so nothing sets a page URL — and kept deliberately, because the probe and the
  verification loop are the expensive things to rebuild. `videos.tsx` renders it in one place and keys it by
  page and source index, so a new source starts a fresh watchdog budget instead of inheriting a spent one.
- `findTmdbId()` in `tmdb.ts` is exported and currently unused; it is the bridge for anything that arrives
  without an id.
- `bookshelf-screen.tsx`, `hint-row.tsx` and `services/bookshelf/` are imported nowhere — in-progress book
  work, left alone deliberately.
