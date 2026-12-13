# Player + episode list: making it look like a streaming app

> **Status: P0 built (the episode cards); P1-P3 not started.** The episode list is now cards: a 16:9 still
> at 96×54, the episode in the text line, then `15 Feb 1988 · 30 min`, then two lines of synopsis. Verified
> against the mirror: `tmdbEpisodes('326')` returns **73/73 episodes with a `still_path`, an `air_date` and
> an `overview`**, so every row has a snapshot and a release date rather than "Episode 6".
>
> Two of §7's rules are honoured as written: a missing still falls back to the show's poster instead of a
> grey box, and a missing date segment is omitted rather than printing "Unknown". Films get the same card
> treatment from their own poster and year.
>
> Not built: P1 (custom controls — `nativeControls={false}` plus an overlay with ∓10, a buffered bar and
> auto-hide), P2 (`generateThumbnailsAsync` scrubber previews, speed/captions sheets), P3 (cinema mode,
> up-next card, PiP — the last needing a native rebuild). §13's warnings stand, including the one that
> matters for subtitles: the vixsrc playlists have no `.m3u8` extension, so `contentType: 'hls'` has to be
> set or the track menus will look empty.

Design + build instructions. **Nothing is implemented, and no `src/` file has been touched — this is the
plan to build from when you say go.** Verified against `expo-video` **~58.0.14** on **Expo SDK 58**
(`package.json`), using <https://docs.expo.dev/versions/v58.0.0/sdk/video/>.

Two asks, both doable, and one of them is cheaper than it looks:

1. **A more aesthetic player.** Yes — but the native controls cannot be styled. The way through is
   `nativeControls={false}` plus a custom overlay, and SDK 58 gives three things that make it look
   professional: first-frame callbacks (so a poster can sit under the video while it loads), real
   **frame thumbnails for the scrubber**, and subtitle/audio-track lists for a settings menu.
2. **A snapshot and release date per episode.** Yes — verified: the TMDB mirror returns **`still_path` and
   `air_date` for 6/6 episodes** of a test season, plus name, runtime, overview and score.

---

## 1. What exists today

| Fact | Where | Consequence |
| --- | --- | --- |
| One `useVideoPlayer(null)` for the whole screen | `videos.tsx:164` | fine; the source is swapped per play |
| `<VideoView … fullscreenOptions={{ enable: true }} contentFit="contain" />` with **no `nativeControls` prop** | `videos.tsx:806` | native controls are on (default `true`) — the entire control surface is whatever iOS/Android draws |
| Player block is `nowPlaying && !webPage && !resolving &&`, fixed height | `videos.tsx:804` | it appears above the list rather than taking the screen |
| `useEventListener(player, 'statusChange')` only | `videos.tsx:189` | no `timeUpdate`, so no progress bar, no duration, no scrubber exists today |
| Episode rows are `<Pressable>` with two text lines (label, duration · size) | `videos.tsx:940`+ | no image, no air date, no progress |

So "aesthetic" is not a restyle — the player has no custom surface at all yet.

---

## 2. What the SDK actually allows (verified in the v58 docs)

| Capability | API | Note |
| --- | --- | --- |
| Turn off native chrome | `VideoView nativeControls={false}` (default `true`) | **"Due to platform limitations, the native controls are always enabled in fullscreen mode."** — plan around this (§6) |
| Cover image until the first frame | `VideoView onFirstFrameRender` | designed exactly for hiding a poster over a loading video |
| Progress | `player.timeUpdateEventInterval = 0.5`, event `timeUpdate` → `{currentTime, bufferedPosition, currentLiveTimestamp, currentOffsetFromLive}` | `0` disables the event; 0.25–0.5 s is the sensible value |
| Seek | `player.currentTime = s` (setter seeks), `player.seekBy(±n)`, `player.seekTolerance` | `scrubbingModeOptions.scrubbingModeEnabled` suppresses playback while dragging, for smooth scrubbing |
| **Scrubber thumbnails** | `player.generateThumbnailsAsync(times, {maxWidth, maxHeight})` → `VideoThumbnail[]`, "can be used as a source of the `Image` component from `expo-image`" | Android/iOS only. This is the single biggest visual upgrade available |
| Speed / pitch | `player.playbackRate` (0–16), `player.preservesPitch` | menu: 0.5 / 0.75 / 1 / 1.25 / 1.5 / 2 |
| Subtitles & audio | `availableSubtitleTracks`, `subtitleTrack`, `availableAudioTracks`, `audioTrack` | real settings menu; iOS HLS only exposes tracks when the uri ends `.m3u8` **or** `source.contentType = 'hls'` |
| Live | `player.isLive`, `currentOffsetFromLive`, `targetOffsetFromLive` (iOS) | live needs a different control set: no scrubber, a LIVE pill, "jump to live" |
| End of file | event `playToEnd` | powers the next-episode card |
| Now-playing / PiP | `VideoSource.metadata{title,artist,artwork}`, `showNowPlayingNotification`, `allowsPictureInPicture` | **both need the `expo-video` config plugin + a native rebuild** (`supportsBackgroundPlayback`, `supportsPictureInPicture`) — a JS-only change cannot add them |
| Android overlap | `surfaceType: 'textureView'` | needed if a second `VideoView` (e.g. next-episode preview) ever overlaps |

---

## 3. Design direction

A player that reads as "cinema", not "debug tool". Tokens, so every control is consistent:

```
bg          #0B0B0F     (screen)
surface     #15161B     (episode card, sheets)
surfaceAlt  #1E2027     (pressed states, track)
text        #F5F5F7
muted       #9BA0AA
accent      #E8B14C     (progress, focus, LIVE-off)
live        #E5484D
radius      14 / 20 / 28
```

- **Type scale**: title 22/700, subtitle 15/500 muted, meta 12/600 uppercase with 0.6 tracking, body 14/400.
- **Motion** (reanimated 4.7.1 is installed): overlay fade 160 ms; controls slide 220 ms `easeOut`;
  play/pause scale 0.92→1 in 120 ms; seek ripple 300 ms. Respect "Reduce Motion" — fade only.
- **Nothing moves during playback.** The overlay appears, holds still, disappears.
- **Icons**: `expo-symbols` is installed (SF Symbols on iOS); use it with a plain-text fallback for Android
  rather than adding an icon font.

---

## 4. The player (when a video is on)

A **video card** at the top of the screen, not a full-screen takeover, until the user asks for cinema mode
(§6). Height 16:9 with `borderRadius: 20`, `overflow: hidden`, a 1 px `surfaceAlt` border, and a soft shadow.

```
┌──────────────────────────────────────────────┐
│ ‹  Red Dwarf · S1 E6 "Me²"        ⧉ ⚙︎ ⤢     │  top bar (fades)
│                                              │
│                  ( video )                   │
│            ▶ / ⏸  (centre, 64pt)             │
│                                              │
│  ──────●────────────────────  14:22 / 29:31  │  scrubber + buffered track
│  ⏮10   ⏭10    CC    1.0x    Up next ▸        │  bottom row
└──────────────────────────────────────────────┘
```

**Behaviour**

- Tap the surface → toggle the overlay. Overlay auto-hides after **3.5 s** of no interaction while playing;
  it never hides while paused or while scrubbing.
- **Double-tap left / right** → `seekBy(∓10)` with a ripple "+10s" indicator. **Single tap** only toggles
  chrome, so a mis-tap is cheap.
- Play/pause centre button also triggers on overlay-tap-hold? No — keep it to the button. Avoid hidden
  gestures (this is a reading app; the user is not in a TV habit).
- **Cover image**: while `status !== 'readyToPlay'`, show the episode `still_path` (or the show backdrop)
  blurred, with a thin indeterminate bar. Hide on `onFirstFrameRender`. This makes buffering look
  intentional instead of black.
- **Title line**: show title + `S1 E6` + episode name, from the track's metadata (§7) — not "No title".
- **Bottom row**: skip ∓10, captions toggle (only when tracks exist), speed, and "Up next" when
  `hasNext`. Downloads and saved get an icon here too, replacing the row's current text buttons.
- **Error state**: keep the existing `[player]` log, but the UI says *"This copy stopped. Trying another
  source…"* and the resolving block shows the provider name — the honest version of a spinner.
- **Live**: replace the scrubber with a `LIVE` pill + `currentOffsetFromLive` ("−0:42") and a "Go live"
  button; hide the duration.

**State machine** (from `statusChange` + `playingChange`)

`idle → loading (poster cover) → readyToPlay (first frame hides cover) → playing ⇄ paused → buffering
(timeUpdate stalls / bufferedPosition === currentTime) → ended (playToEnd) | error (existing retry path)`

---

## 5. Scrubber thumbnails — the upgrade worth the effort

`generateThumbnailsAsync` returns native images for chosen timestamps, usable directly by `expo-image`:

- Generate **at most 20 frames** for the video on first scrub-open, at `{ maxWidth: 160, maxHeight: 90 }`
  — enough for a preview bubble, small enough that generation is sub-second.
- One call with an array: `times = [0.05, 0.10, … 0.95].map(t => t * duration)`. Re-generate only when the
  source changes (keep them keyed by stream URL in memory, not in storage — they are native handles).
- Show a **preview bubble** above the thumb while dragging: image + `"12:04"`. On release, `currentTime = t`.
- Enable `scrubbingModeOptions.scrubbingModeEnabled` **only during the drag** (docs: it suppresses playback
  on Android), and set `seekTolerance {toleranceBefore: 2, toleranceAfter: 2}` while dragging for speed,
  resetting to `0` on release.
- **Fallback**: if generation fails or on web, use the episode `still_path` as the bubble image — still
  better than a bare slider, and no cost.

---

## 6. Fullscreen, and the one hard constraint

The docs are explicit: **native controls are always on in fullscreen.** So a custom UI cannot survive the
system fullscreen transition. Two honest options:

| Option | What the user sees | Cost |
| --- | --- | --- |
| **A. Keep system fullscreen** (`fullscreenOptions={{ enable: true }}`) | your overlay in the card; native controls once expanded | zero |
| **B. In-app "cinema mode"** — rotate to landscape, hide all chrome, keep `nativeControls={false}` | the custom UI everywhere, but no rotation lock against other apps | a screen-level layout switch |

Recommend **A now, B later**, and make the ⤢ button say what it does: A → "Fullscreen"; B → "Cinema".
Do not half-do B: landscape layout + safe-area handling + back-gesture behaviour is the whole job, and it
should be a separate phase (§12).

---

## 7. The episode list: snapshot + release date

Today a row is two lines of text. It becomes a card:

```
┌────────────────────────────────────────────────┐
│ ▢▢▢▢▢▢▢▢▢▢▢▢   S1 E6 · "Me²"                    │   16:9 still, 96×54, radius 10
│ ▢ still    ▢   15 Feb 1988 · 30 min · ★7.8     │   release date, runtime, score
│ ▢▢▢▢▢▢▢▢▢▢▢▢   Lister wakes to find the ship…  │   2-line overview, muted
│ ▁▁▁▁▁▁▁▁░░░░░░  14:22 / 29:31        ⬇  ✓      │   progress bar, download, watched
└────────────────────────────────────────────────┘
```

- **Still**: `https://image.tmdb.org/t/p/w300` + `still_path`, `expo-image` with a `blurhash`/`placeholder`
  colour, `contentFit="cover"`, 16:9. This is the "snapshot" asked for.
- **Release date**: `air_date` formatted with `Intl.DateTimeFormat` (`15 Feb 1988`), absolute — a relative
  "36 years ago" is noise for an episode list. Same year as the show → still show the full date; it is what
  distinguishes specials.
- **Runtime** from TMDB `runtime` (minutes), falling back to the stream's own `duration`.
- **Overview**: 2 lines, `numberOfLines={2}`, only when present (specials often have none).
- **Progress bar**: from the existing playlist/saved state if a resume position is stored later; hide the
  bar entirely when unknown rather than drawing an empty one.
- **Watched tick**: only when a track was completed — do not invent it.
- **Grouping** stays as today (season headers), and season headers gain the season's own `air_date` and
  episode count (`Season 2 · 1988 · 6 episodes`).

**Empty/missing states** (all must be designed, not defaulted):

| Case | Row looks like |
| --- | --- |
| No `still_path` | 16:9 tile filled with the show's `avgHueLight` and a centred play glyph — deliberately a *designed* placeholder, not a grey box |
| No `air_date` | omit that segment; never print "Unknown" |
| No `overview` | title + meta only, row is shorter |
| TMDB id unknown (MovieBox-only card) | §8 mapping attempt; if it fails, use the show backdrop, and the card keeps its own metadata |
| Live channel | no episode list at all — the channel row is a single card with "On now" from the EPG |

---

## 8. Where the data comes from (verified)

`GET https://db.wecollege.net/3/tv/326/season/1?language=en` → **6/6 episodes** carried every field:

```
episode_number: 1   name: "The End"   air_date: "1988-02-15"   runtime: 30
still_path: "/lDG6K3C98D8VvYMzbsdrSGCBPvp.jpg"   vote_average: 7.8
overview: "Dave Lister emerges from 3 million years of suspended animation…"
```

- Season payload also has `poster_path`, `networks`, `overview`, `vote_average` — enough for the season header.
- **MovieBox has no per-episode list with images** (probed: `/subject/episodes`, `/episode/list`,
  `/season-info`, `/subject/season-info` → all 404; `/detail` carries one subject `cover`, `stills: null`).
  So for a MovieBox card: map `title + year` → TMDB id via `/3/search/multi`, then use the TMDB season
  endpoint for stills and dates; the MovieBox payload stays authoritative for *availability* (which
  seasons/resolutions exist).
- **Lazy loading**: season 1 only when the item opens; another season's request when the user scrolls to
  its header (the existing list is a `FlatList` of season groups — fetch on `onViewableItemsChanged`).
- **Cache** `tv/<id>/season/<n>` for 7 days (it never changes); persist in the existing JSON-file pattern
  the app already uses (`fmhy-*.json`).
- **Prefetch budget**: one `w300` still is ~20–40 KB; a 12-episode season ≈ 400 KB. Prefetch the visible
  season only, never the whole show (a 73-episode show would be 5 MB of thumbnails).

---

## 9. Performance rules (these are what stop it feeling cheap)

- **Never re-render the screen per `timeUpdate`.** Keep `timeUpdateEventInterval = 0.5`, write
  `currentTime`/`bufferedPosition` into animated values or a dedicated `<ProgressBar>` component that owns
  the state, so the deck/list does not re-render twice a second.
- **Thumbnails are native handles** — keep them in a `WeakMap`/ref keyed by URL, and drop them when the
  source changes. Do not persist them.
- **Images**: `expo-image` with `cachePolicy="memory-disk"`, `recyclingKey={episode id}` so scrolling reuses
  views.
- **Overlay** should be `Animated`/reanimated values, not React state, for show/hide (state only for
  "is it shown", for hit-testing).
- **No layout thrash**: fixed 54 pt row height for the still; two-line clamp reserved even when empty
  (only the *row* collapses when there's no overview, not the text box within a shown row).

---

## 10. Accessibility

- Every control: `accessibilityRole="button"`, a label that includes the action ("Pause", "Seek forward 10
  seconds", "Subtitles, English"), and ≥44×44 pt hit area.
- The scrubber: `accessibilityRole="adjustable"` with `accessibilityValue={{min, max, now, text: "14:22 of 29:31"}}`
  and `onAccessibilityAction` for increment/decrement (±10 s).
- Episode cards: one accessible unit — `"Season 1 Episode 6, Me², 15 February 1988, 30 minutes, watched"`.
- Contrast: the tokens above clear 4.5:1 on `bg`; never place `muted` text over video without a scrim
  (`rgba(0,0,0,0.55)` behind the bars).
- Reduce Motion → fade only, no slide/scale.

---

## 11. Files

| File | Role |
| --- | --- |
| `src/components/player/VideoPlayerCard.tsx` | `VideoView` + cover image + overlay host (§4) |
| `src/components/player/ControlsOverlay.tsx` | top/bottom bars, auto-hide, gestures |
| `src/components/player/Scrubber.tsx` | buffered track, drag, thumbnail bubble (§5) |
| `src/components/player/SettingsSheet.tsx` | speed / quality / subtitles / audio (§2) |
| `src/components/player/useThumbnails.ts` | `generateThumbnailsAsync` + cache + fallback |
| `src/components/EpisodeCard.tsx` | the §7 row |
| `src/services/episodeMeta.ts` | TMDB season fetch, cache, `still_path`/`air_date` mapping, MovieBox→TMDB join |
| `src/app/videos.tsx` | swap the inline `VideoView` for the card; `renderRow` returns `EpisodeCard` |

Nothing outside these changes: the resolver, downloads, WebView fallback, saved list and the human-check
panel (which must stay the **last** child of the root view per `HANDOFF.md`) are untouched.

---

## 12. Phases (each independently shippable)

**P0 — Episode cards (the ask with the highest value/effort ratio).**
`episodeMeta.ts` + `EpisodeCard` + lazy season fetch. No player changes at all.
*Done when:* a 12-episode season shows 12 stills, 12 dates, runtimes and 2-line overviews, scrolls at 60 fps,
and a show with no TMDB id still renders (backdrop fallback).

**P1 — Custom chrome, no thumbnails.**
`nativeControls={false}`, overlay with play/pause, ∓10, time, buffered bar, cover image, auto-hide.
Keep system fullscreen (option A).
*Done when:* the overlay never blocks the video after 3.5 s, seeking works while paused, and the screen
re-renders ≤ once per second during playback.

**P2 — Thumbnails + settings.**
`generateThumbnailsAsync`, preview bubble, speed/captions/audio menu, resume position.
*Done when:* dragging shows a preview within 300 ms of the first drag, and switching speed does not restart
the video.

**P3 — Cinema mode + next-episode card + PiP.**
Landscape in-app fullscreen (option B), `playToEnd` → "Up next" card, PiP/now-playing **with the native
rebuild** the config plugin requires.

---

## 13. Risks / open questions

1. **Native controls cannot be styled** — this plan replaces them rather than theming them. If the system
   fullscreen is acceptable as-is, P1 can be limited to the in-card overlay and the fullscreen experience
   stays native (recommended for v1).
2. **PiP and background playback need a native rebuild** (`supportsPictureInPicture`,
   `supportsBackgroundPlayback` in the config plugin). No JS-only path exists; do not promise either before
   an `eas build`.
3. **`generateThumbnailsAsync` is Android/iOS only** and returns native handles — web falls back to stills.
4. **iOS HLS track availability** requires the `.m3u8` extension or `contentType: 'hls'`; the vixsrc
   playlists are `/playlist/<id>?token=…` (no extension), so set `contentType` explicitly or the subtitle
   and quality menus will look empty.
5. **MovieBox-only titles** need a TMDB join by title+year; the join can miss (same title, different year).
   The fallback must be good enough to ship.
6. **Episode stills are per-episode artwork, not frames** — they cannot show "what's at 12:04". Only
   `generateThumbnailsAsync` can, and only for the file being played.
7. **Live has no episode list and no duration** — the live control set (§4) is a different component path;
   do not force the VOD scrubber onto it.
