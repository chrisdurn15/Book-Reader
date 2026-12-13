# Handoff — video / "Frontsideo" feature

Written at the end of the session that made frontside streams play in the app's own player.
Read this before touching `src/services/videoSearch/` or `src/app/videos.tsx`.

The two notes in `fmhy-extractor/` (`HANDOFF.md`, `HANDOFF-TESTING.md`) are **stale**: they describe a
native background-task launcher and a Playwright server that no longer exist in the app. The server in
`fmhy-extractor/server.py` still runs and still works, but it is optional (`EXPO_PUBLIC_FMHY_API_URL`)
and the app does not need it.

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

## Docs written in this repo (read before touching the matching area)

**`BOOKS-AUDIT.md`** is the book-reader survey and its implementation record: **LibGen works but the app can't reach it** — the two live
mirrors (`libgen.la`, `libgen.vg`) are not in the search list, and `/get.php?md5=` is an HTML landing page so
downloads save a web page (the real chain is `get.php?md5=…&key=…` → `cdnN.booksdl.lc`). It also carries the
full **Anna's Archive removal inventory** (~1,463 lines, 8 files, 3 screens) and the trim list (an
unreachable `/book-search` stack, two LibGen implementations, two mirror lists).

**`THEME-SPEC.md`** is the visual template for the video side: **Nocturne** (dark, primary) and **Matinee**
(light twin), with computed contrast ratios, a four-level depth system, exact gradient stops, the
poster/`avgHue` wash, a component-by-component map and a mechanical migration off `readerThemes.ts`.
The Videos area stops inheriting the reader's beige; the reader keeps its three themes.

**`PLAYER-UI-SPEC.md`** is the player + episode-list design: why the native controls have to be replaced
(`nativeControls={false}`) rather than styled, the SDK 58 APIs that make it look professional
(`onFirstFrameRender` cover image, `generateThumbnailsAsync` scrubber frames, subtitle/audio track lists),
and the per-episode **still + air date** — verified to come back for 6/6 episodes from the TMDB mirror.
Not implemented.

**`VIDEOS-HOME-SPEC.md`** is the design for the Movies & TV screen: a home deck of ~20 popular titles from a
**randomly picked source**, and a single search bar whose trailing dropdown selects the directory (replacing
the three chip rows). Not implemented — spec only, with the deck pool, the per-directory request recipes, the
card mapping and the states/copy.

**`SOURCE-LIVE.md`** is the fourth survey and answers "what about live broadcasts": the official FAST
catalogues (Pluto's keyless 474-channel API with EPG and HLS, i.mjh.nz guides), the `iptv-org` universe
(18,933 streams with logos, EPG and **per-stream `user_agent`/`referrer`** — four of four streams fetched
`#EXTM3U` from this machine), and the keyless live-sports API
`h5-sport-api.aoneroom.com/wefeed-h5api-bff/sport/aggregate-v1`. It also explains why live needs different
health rules (minutes-scale cooldowns, geo dominant, EPG freshness as the liveness signal).

**`SOURCE-ROTATION.md`** is the third survey and answers "what happens when these die": it points at the
public rotating lists that actually exist (Kunai's generated `provider-status.json`, the
`tmdb-embed-providers` probe helpers, CloudStream repo manifests), records the **proven quarantine rules**
(404/410 → 24h, persistent 5xx → 1h after 2 titles or 3 consecutive fails, 429 is definitive, unknown ranks
with healthy), and corrects the record on **movy.sx** — it *is* a source (`api.wecollege.net`, 16 lanes,
STREAMCRYPTO `enc=2`), just refused from this network. Also notes that the `x-playback-environment` claim
did not reproduce.

**`SOURCE-API-LIST.md`** is the second survey: it proves **`db.wecollege.net/3/` is a keyless TMDB API**
(search, cards, descriptions, seasons, IMDb join — nothing to sign up for), records a working TMDB key found
in the wild, catalogs the 12 curated provider templates with which are dead, and gives the checklist for
finding the next one. movy.sx was chased and disproved as a source (TMDB front + Amazon ads); its metadata
call is the find.

**`SOURCE-CATALOGUE.md`** is the follow-up list: the two catalogues (MovieBox and Vix), the exact
keyless endpoints for search / metadata / seasons / streams, the field-by-field metadata map (poster,
blurHash, description, rating, duration), and the instructions for building a resolver registry. Nothing
in it is implemented yet.

**`SOURCE-TRACE.md`** answers "where do these sites get the videos": they are all skins over MovieBox
(`mwVault`, the `*.hakunaymatata.com` CDNs), and an episode can be resolved by **two plain HTTP
requests** to `vidlink.pro` (TV, MP4 qualities with `duration`) and `vixsrc.to` (films, HLS with
subtitles) — no WebView, no player, no capture. Read it before extending the capture path; the WebView
is still needed to *find* a title, not to *resolve* an episode.

**`FRONTSIDE-MINING.md`** records which of the ~40 curated frontsides can actually play a specific
episode (Red Dwarf S1E6), what their URL shapes and player families are, and how they were measured.
Read it before changing how sites are discovered, ranked or retried — it is the evidence behind the
`fmhy-site-records.json` learning and the `MAX_DISCOVERED` change, and it holds the recipe for
re-mining (`fmhy-extractor/mine/`).

## What the user wants (their words, condensed)

- Search from a third-party "frontside" list, play **inside the app**, download when possible.
- "We should always type into the site's own search box."
- "We don't need to fake the tick, a real user is actually using this… when needed the in-app browser
  becomes visible… then when they're through the in-app browser is hidden again and the video plays
  through the app."
- "Every website uses the one time captcha check then hide so we can just use an in app video player."
- Automatic source ranking over hand-maintained order. Nothing manual if avoidable.

## State at handoff

Last commits (newest first):

```
59a937e fix(video): check every ranked site, and say what each one answered
c751def feat(video): look for an episode on another site before falling back
cff9666 feat(video): list every season, and retry a player that found no source
7deefb6 docs: record the phone result, the backends, and the season API in the handoff
```

- `npx tsc --noEmit` clean; `npx expo lint` adds no new findings (one pre-existing `WebView<{}>` warning
  and ~30 pre-existing errors elsewhere in the repo).
- **No native rebuild is needed** for any of this. Everything is JS; the user reloads the dev client.
- **Native playback is verified on the phone** (Red Dwarf S1E1 played in `expo-video` from
  `media.punkflix.net`, with `Referer: https://player.cinezo.live/`). See "The phone test" below for
  what it logged and what still fails.
- **Season browsing works** via the sites' own JSON (below), verified with Playwright: Red Dwarf now
  comes back as 73 episodes across 12 seasons, not 6.

## How the feature works now

Hidden WebView (`src/services/videoSearch/fmhyWebView.tsx`) drives the frontside site with DOM scripts,
then the video plays in `expo-video`. The in-app WebView overlay is only a fallback.

1. **Search** (`searchFmhyOnDevice`): for each of the first 3 ranked sites it types the query into the
   site's own search box, then tries URL patterns (`/search/movie/<q>`, `/search?q=`, `/?q=…&search=1`,
   `/browse/<q>`). Each site gets a 22s slice of the 60s budget so one broken site cannot starve the
   others. Result cards must match the query (`titleMatches`) or the trending grid gets returned as
   "results" — that was the Red Dwarf → Mentalist/Loki bug. A card carries the poster the site itself
   renders (`thumb`) and, when its URL says so, whether it is a `show` or a `movie` (`kind`); without
   those the app's rows are blank and unlabelled. `READ_CARDS_JS` also skips UI links that look like
   cards ("Play", "More Info", platform logos) — they are anchors with icons, not titles.
   **Search is one search for films and shows**: the screen has no kind tabs, the archive queries both
   collections at once and labels each item from its `collection`, and the frontside path labels from
   the card's URL.
   **It stops at the first complete source.** `coversEverything()` decides: a show needs several seasons
   or 8+ episodes (six episodes of a seventy-three-episode show is partial), a film needs one playable
   URL. The site that satisfies it is remembered per title in `fmhy-title-picks.json`
   (`noteTitleSite`/`preferredSiteFor`, a week long), and the next search of that title starts there —
   so a repeat search finishes on its first site instead of walking the list. That cache is why the
   search does not have to be exhaustive: it is short because it remembers, not because it guesses.
2. **Item** (`openCard` → `loadFmhyItemOnDevice`): the detail page yields
   - `episodes`: anchors carrying `?episode=` — a show's real episode list, title from `<b>` inside the
     anchor, season/episode parsed by `seasonEpisode()`;
   - `urls`: player embeds / media files, with YouTube/Vimeo trailers dropped (`isTrailerUrl`) and a
     same-host `/watch/…` wrapper dropped when a cross-host embed exists.
   Rows whose URL is not a media file get `needsStream: true`.
   When the page lists episodes, `allEpisodes()` replaces that list with the **whole show** from the
   site's own JSON (same section, step 0 below): a page only ever renders the season it displays.
3. **Play** (`videos.tsx` → `resolveFmhyStream`): for a `needsStream` row the hidden browser loads the
   page, passes a human check if the site asks for one, opens the player iframe **as the top document**,
   and reads the media request out of `performance.getEntriesByType('resource')`. The app then plays that
   URL in `expo-video` with the header the CDN demands. The hidden browser mutes its players and then
   blanks the page (otherwise you hear a video nobody can see).
4. **Fallback, in order.** A refused stream is read **once more** first: `bcdn4` answered the app's
   player with HTTP 429 because the hidden browser had just fetched the same signed file, and a fresh
   capture carries a new signature. Then `resolveFmhyStreamElsewhere()` tries the *same episode on
   another frontside* (step 5). Only when every site has nothing does the app stop and say so — it offers
   the site's own page in the in-app WebView overlay (with the existing watchdog) instead of opening it,
   because a site that could not serve the episode to the app generally cannot serve it to its own page
   either.
5. **Second site** (`resolveFmhyStreamElsewhere`): two passes. **Pass 1 — learned route:** a site that
   has played before keeps its page shape as a template (`episodeTemplate()`, stored in
   `fmhy-site-records.json`), so `/play?id={id}&type=tv&season={s}&episode={e}` is filled in for the new
   episode and opened directly: one page load, no search, no detail page, no episode list.
   **Pass 2 — discovery:** `/tv/<tmdbId>` then `/series/<tmdbId>`, the page must name the show
   (`titleMatches`), must list the same season/episode (`seasonEpisode`), and its player must not be
   the one that just failed (`triedPlayers`: a shared player means shared backends). Sites are ordered by
   measured outcomes (`orderForRetry`: played first, never-tried next, just-failed last), bounded by
   `ALTERNATIVE_BUDGET_MS = 90000` and a `stopped()` callback, and the resolving row names the site being
   tried. Two rules that took a phone log to get right: a page that answers with a human check must have
   it passed (otherwise every Cloudflare site looks empty), and a 404-looking page means "try this site's
   other show route" while a real page for a different show means the site has no such routes at all.
   Every outcome is logged (`no show page at …`, `opened "…", not "…"`, `has the show but not S1 E6`,
   `its known route had nothing`, `its player had nothing either`). A win is remembered under both page
   URLs *and* as that site's template, so the next episode is one load.
   **`ghostflix.st` is the one site measured to play S1E6** (see `FRONTSIDE-MINING.md`); it is seeded in
   `FRONTSIDES`/`SEED_TEMPLATES` as a cold start and its learned record takes over afterwards.

0. **Seasons** (`allEpisodes` in `fmhyWebView.tsx`): the TMDB-backed frontsides keep their episode data
   in JSON on their own origin — `/api/tv-seasons?id=<tmdbId>` and `/api/tv-episodes?id=<tmdbId>&season=<n>`
   → `{episodes:[{episode_number, name, runtime, overview}]}`. `showEpisodesExpression(id, template)`
   fetches every season in one round trip from the page that is already open (so no CORS, no navigation)
   and rewrites the season/episode of an episode link the page did show, keeping the site's own URL shape.
   `evalInPage()` therefore awaits a promise return. The id comes from `showIdFromUrl()` (`/tv/326`,
   `/watch/tv/326`, `tmdb-tv-326-…`); films return `[]` and keep their page. The item list already groups
   by `ep.season`, so nothing in `videos.tsx` had to change. **Verified with Playwright**: show 326 → 73
   episodes in 12 seasons; show 107487 (the documentary that used to be a single dead "Open on …" row)
   → its 3 named episodes.

## Hard-won facts (do not re-derive these)

- **The phone log tags are `[fmhy]` and `[player]`.** Every decision point in `resolveFmhyStream` /
  `captureStream` / `play()` says what it did, and `statusChange` prints `error.message` under
  `[player]`. When something fails, ask for those lines first: they distinguish "capture found nothing"
  (the site) from "the CDN refused the app's player" (the header/URL).
- **The player's backends are load-balanced and refuse in windows.** A failing episode logged
  `embed stayed silent (no media request seen)`, and the embed's own DOM said *"No working sources
  found… Retry"* — while S12 E2 played from a completely different CDN minutes later
  (`a2.whysosigmabro.cfd/api?d=…&seg=index.m3u8`, note the URL does not *end* in `.m3u8`). The cinezo
  player asks `q.vidgold.vip` (returns `{"source":null}` for everything from outside the page),
  `punkflix.net/tv/<id>/<s>/<e>.json` (403/404/502 depending on the minute, `media.punkflix.net`
  signed URLs when it answers) and `proxy.yenime.net` / `proxy1.flikhub.net` (CORS-blocked from
  headless Chromium). **So a silent embed means that site has nothing for that episode right now** —
  its own watch page will show the same "no working sources", which is why the in-app browser is not
  a fallback worth taking silently.
- **A retry does not fix it; another site might.** S1E6 (the episode that never plays on arrowtv) was
  probed on every ranked frontside with Playwright. Verdicts, which are what the second-site hunt now
  reports in its log:

  | Site | `/tv/326` | Verdict |
  | --- | --- | --- |
  | arrowtv.net | Red Dwarf, 6 eps of the displayed season | the failure itself |
  | cinezo.st | Red Dwarf, S1E6 link, embed `player.cinezo.live/embed/tv/326/1/6` | **same player**, same punkflix hash even for S1E1 → skipped |
  | flystream.net | Red Dwarf, S1E6 = `/tv/326?play=1&season=1&episode=6` | only ever serves `api/imdb-trailer-media/…mp4`, an IMDb **trailer** |
  | 7movies.mn | "Red Dwarf (1988) — Watch on 7Movies", no episode links, `embed.vidrift.net` | player shows **Amazon ads**; its `/tv/326/watch` route was also tried |
  | shuttletv.pk, sweetfox.st | their home page, no show data | no such route |
  | atlantic.bz | "This page drifted off the map." | 404 |
  | catflix.mov | navigation never settles (Turnstile) | unusable |

  So `resolveFmhyStreamElsewhere()` could not save an episode like S1E6 from that list — which is why
  the whole fmhy list was mined instead (`FRONTSIDE-MINING.md`). Three sites do serve it and are now
  seeded: **ghostflix.st**, **cinemaos.in** (the same file through another CDN) and **movienerds.site**,
  and so does the provider **`vidlink.pro`** — `https://vidlink.pro/tv/326/1/6` plays it with nothing in
  front of it. The dialog naming the sites that were checked is still the honest output when nothing has it.
- **Providers are the layer under the aggregators, and they are cheaper to use.** Almost every fmhy
  "streaming site" is a skin over one of a few players, and those players take a TMDB id and an episode
  directly. `PROVIDER_TEMPLATES` in `fmhyScrapeScripts.ts` is tried **first** by the retry, before any
  site is opened: one page load each, no search, no detail page, no episode list. A site like
  **VylaTube** (`yt.vyla.cc`, the one with "66 sources") is not a player at all — it is a cycle over
  providers: hash routes (`#/watch/tv/326/1/6`), every link `href="#"` (so `READ_CARDS_JS` is blind to
  it, which is why mining called it "no search results"), and a pill in the player (`#embedServerBtn`)
  whose menu is *Reload / Next Server / Cancel*. Cycling on S1E6 walked **Cinezo → CineSrc → FlaxMovies →
  nxsha → VidBolt → VidFast → VidLink**, and only VidLink played. That cycle is the cheapest way to find
  new providers; embedding the other five directly returns nothing.
- **Only the multi-server section is scraped** (`SOURCE_SECTIONS` in `fmhyScrapeScripts.ts`). The full
  list is 246 hosts, and walking it made a search slow enough to be useless on the phone; the sites that
  played were in that section, and the players under them are reached through `PROVIDER_TEMPLATES`
  regardless. Widen the one array if breadth ever matters more than speed.
- **Search is learned per site, and inherited by shape.** A search does two things worth keeping: how
  the site answered (its own search box, or which URL-route family from `searchCandidates()`), and what
  shape it is — `READ_SITE_FINGERPRINT_JS` returns framework + box + anchors, and `siteFingerprint()`
  folds that into a key like `vite+box+cards`. Both go into `fmhy-site-records.json` via
  `noteSiteSearch()`. `profileFor(domain, fingerprint)` then answers for a *renamed or mirrored* domain
  by finding another site with the same fingerprint, which is the point: these sites are renamed
  constantly and the recipe should not be code. `preferCandidateFamily()` moves the route that worked to
  the front. Measured over the multi-server section: typing into the site's own box is what works almost
  everywhere (lookmovie*, watchseries.bar, tvids, hydrahd, arc018, …), so URL-route learning is for the
  minority that ignore `?q=`; the fingerprints are coarse (`vite+box` covers many sites), so
  `fmhy-extractor/mine/learn_profiles.py` records richer per-site detail (episode shapes, player hosts)
  for choosing seeds by hand.
- **Two multi-server sites list the whole show**: `hydrahd.com`/`hydrahd.app` return **74 episodes** at
  `/watchseries/<slug>/season/<s>/episode/<e>`, and `arc018.stream` returns 72. Their players are the
  open problem (hydrahd's container does not exist until it mounts; the page says "switch server using
  options below"), which is why they are not seeds yet — an unplayable source is the thing the user
  rejected arrowtv for.
- **The multi-server list is ~106 hosts / 55 domains**, and about a third are dead, parked or
  Cloudflare-walled. `fmhy-extractor/mine/learn_profiles.py` is how to re-measure it after the list
  changes.
- **`[fmhy] stream refused; reading it again once`** is the 429 retry. `bcdn4.hakunaymatata.com` (and
  this CDN family) counts requests, so the app's player can be throttled by the capture that preceded
  it. The fresh read produces a new `sign`/`t`, which is why a second attempt usually plays. If a
  captured stream still fails, `[player] error on …` names the URL and the CoreMedia reason.
- **A stream appearing is not the episode.** Four traps, all of which were actually hit while mining:
  - **Ad clips shared across sites.** `subduepaler.cyou/lp/….mp4` (171–282 KB, 0.0–0.2 min) was the
    "stream" for aether.st, catflix.mov, meowly and moviepire; `macdn.aoneroom.com/…-sd.mp4` (4 MB,
    1.57 min) appeared *identically* on four unrelated sites. **The same stream URL on several sites is
    an ad, never content** — check for that before believing any single result.
  - **Routes that ignore the episode.** `arrowtv.net/tv/326?play=1&season=1&episode=6` streams E1, and
    the page's own text says *"Playing - Episode 1 - The End"*. The same file for every episode also
    came from `media.punkflix.net/s/d9d6b703…` (arrowtv, arrowtv.st, cinezo.st),
    `macdn…/resource/618995a4….mp4` (atlantic.bz, cine-nest) and `nebula.bright67.online/hls/baf8874c…`
    (shuttletv.pk). Comparing E1 with the episode you asked for is what exposes this.
  - **Comparing signed URLs proves nothing.** Signatures, tokens and CDN hosts rotate between two loads
    of the *same* episode, so a difference is not evidence. Compare the file's resource id, the HLS
    segment list, or the duration.
  - **Duration is the arbiter.** Read `mvhd` from the mp4 (first or last 2 MB) or sum the HLS `EXTINF`s:
    an episode is ~29 minutes here, an ad is seconds, a trailer 1–3 minutes. That is how
    `movienerds.site` was confirmed (222 segments, 29.5 min) and how the 1.57-minute `aoneroom` clip was
    rejected.
- **Trailer or episode?** Frontsides host their own trailers as ordinary media files
  (`/api/imdb-trailer-media/<imdbId>.mp4`), so neither the DOM filter nor the captured media tells
  them apart by extension. `isTrailerUrl()` matches `[/_.-]trailers?(…)|imdb-video.media-imdb.com` and
  both the detail reader and `bestMedia()` drop them. Without this a site like flystream would have
  "played" its trailer as the episode.
- **A show's page holds one season only.** Never trust the detail page's episode anchors for anything
  but the URL shape; `/api/tv-seasons` + `/api/tv-episodes` (see step 0) is the complete list. The same
  JSON rescues a page that rendered no list at all — that is what made a real 3-episode show show up as
  one "Open on arrowtv.net" row.
- **The stream is never in the DOM.** Players use hls.js: the URL only ever appears as a network request.
  Resource timing is the way to see it. `READ_DETAIL_JS` can never return it.
- **The CDN requires a Referer.** For `media.punkflix.net` (the cinezo player behind arrowtv.net):
  403 with no Referer or with the frontside's own Referer, **200 with `Referer: https://player.cinezo.live/`**
  — master playlist, variant playlists and `.ts` segments all. So `expo-video`'s `VideoSource.headers`
  (`{ Referer: origin }`) is what makes native playback possible. iOS sends it via
  `AVURLAssetHTTPHeaderFieldsKey` (`node_modules/expo-video/ios/VideoAsset.swift`). It is per CDN, not
  universal: `macdn.hakunaymatata.com` (the seeded sites' stream) answers 200 **with or without** one,
  so a missing Referer is not what makes those fail.
- **`window.ReactNativeWebView.postMessage` exists in the main frame only on iOS**
  (`RNCWebViewImpl.m` builds the shim with `forMainFrameOnly:YES`; Android is main-frame only too). So a
  scan running inside a cross-origin iframe cannot report anything. That is why the resolver re-opens
  the player iframe as the page itself; the `injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}`
  prop is kept only for the day that changes.
- **`injectedJavaScriptBeforeContentLoaded` + `MEDIA_SCAN_JS`** is re-injected on every navigation, so the
  media list is per page; `FmhyBridge.load()` clears it.
- **The site's own page has a trailer.** arrowtv.net detail pages autoplay a muted YouTube trailer in an
  iframe; on a film page it is the only playable URL, which is what "played a version of their player"
  partly was.
- **The human-check panel had two bugs**: the panel's WebView kept `width:0;height:0` even when shown, and
  the panel was the first child of the screen so React Native painted the lists over it. Both fixed —
  keep the host as the **last** child of `videos.tsx`'s root view.
- **arrowtv.net**: shows are `/tv/<tmdbId>` with anchors `/watch/tv/<id>?season=1&episode=N` (only the
  season the page displays; a "Series I/II/…" dropdown swaps the list in place). Players are
  `/watch/...` → iframe `https://player.cinezo.live/embed/tv/<id>/<s>/<e>`. It opens ad pop-ups to
  random hosts on search; `allowsNavigation` blocks those (top frame must stay on the current host).
- **7movies.mn** is a Next.js shell: `/search?q=` returns 200 with the query echoed in the RSC payload and
  its trending grid as anchors, so it scored well for years-in-spirit reasons and its search produces
  nothing usable. The ranker now only counts a query hit inside `alt|title|aria-label`.

## The phone test (how to repeat it, and what it said)

The only way to check the playback half is the phone. Reload the dev client (JS only), open Videos, search
on the fmhy source, tap an episode, and read the Metro terminal, filtering for `[fmhy]` / `[player]`.

What a **working** run looks like (iOS, Red Dwarf S1E1, reduced to the lines that matter):

```
[fmhy] playing S1 E1 · The End from https://arrowtv.net/watch/tv/326?season=1&episode=1
[fmhy] opening https://arrowtv.net/watch/tv/326?season=1&episode=1
[fmhy] no stream in the page; it offers https://player.cinezo.live/embed/tv/326/1/1; opening …/1/1
[fmhy] stream played in the embed
[fmhy] stream https://media.punkflix.net/s/<hash>/index.m3u8?t=…&s=… (referer https://player.cinezo.live/)
[fmhy] handing …/index.m3u8 to the player
[fmhy] stream is playing
```

A **failing** run differs at one line: `embed stayed silent (no media request seen)`, then
`no stream anywhere`, `gave up on <page>`, `no stream read; opening the site page instead`. With the
current code the silent embed first logs `the player says: No working sources found…` and tries
`RETRY_PLAYER_JS`. Two such failures were seen back to back (S1E6 and the documentary), while the same
player answered for S1E1 minutes later — which is why the retry exists and why a failure here should not
be read as a broken episode.

## Testing recipe (this is how the last session verified things)

Python 3.10 + Playwright + Chromium are installed. Run scratch scripts from a directory that is **not**
`%TEMP%` — there is an `%TEMP%\inspect.py` that shadows the stdlib and breaks Playwright
(`module 'inspect' has no attribute 'Signature'`). `C:\Users\Chris\pb\` was used.

To exercise the *real* scripts against a live page, dump them from the module and evaluate them:

```powershell
node --experimental-strip-types -e "const m = await import('./src/services/videoSearch/fmhyScrapeScripts.ts'); const fs = await import('node:fs'); fs.writeFileSync('C:/Users/Chris/pb/scripts.json', JSON.stringify({detail: m.READ_DETAIL_JS, cards: m.READ_CARDS_JS, scan: m.MEDIA_SCAN_JS, click: m.CLICK_PLAY_JS, open: m.OPEN_SEARCH_JS, type: m.typeSearchExpression('red dwarf')}));"
```

Then in Playwright: block cross-site `document` requests on the main frame (that is what the app's
`allowsNavigation` does), `add_init_script` a stub `window.ReactNativeWebView.postMessage` that pushes
into `window.__seen`, inject `MEDIA_SCAN_JS`, `page.goto`, `page.evaluate('(' + scripts.detail + ')()')`,
and read `window.__seen` per frame for `{__fmhyMedia:{url,page,hls}}`.

`evalInPage()` now awaits a promise returned by the page script (that is how the season JSON is read),
so a script that fetches has to be evaluated the same way:
`page.evaluate("() => Promise.resolve().then(() => (" + expr + ")())")`. `C:\Users\Chris\pb\dump_scripts.mjs`
+ `probe_scripts2.py` are the working example: they dump `showEpisodesExpression(...)` and `RETRY_PLAYER_JS`
from the module, then check season lists on `/tv/326` and the Retry button on a failing cinezo embed.

Handy network checks that need no browser (a "no" from these does **not** mean the site is broken, see the
backends note above): `https://arrowtv.net/api/tv-seasons?id=326`,
`https://arrowtv.net/api/tv-episodes?id=326&season=2`, `https://punkflix.net/tv/326/1/1.json`.

Useful one-off checks:

```powershell
# do the injected scripts still parse?
node --experimental-strip-types -e "const m = await import('./src/services/videoSearch/fmhyScrapeScripts.ts'); new Function(m.MEDIA_SCAN_JS); new Function('return (' + m.READ_DETAIL_JS + ')');"
```

Also note: PowerShell mangles backticks and `$` in inline JS — write script files, and use
`git commit -F file` for messages. `python -c "exec(open(r'…').read())"` also works.

## Known gaps / obvious next steps

1. **Native playback: verified.** Red Dwarf S1E1 played on the phone from a captured
   `media.punkflix.net/…/index.m3u8` (`Referer: https://player.cinezo.live/`, logged as
   `[fmhy] stream is playing`) — the CDN does honour `VideoSource.headers` for segments. S12 E2 later
   played from a different CDN (`a2.whysosigmabro.cfd`), so the captured URL is not always a `.m3u8`
   *path*: it can be an API URL whose `seg=` parameter names the playlist.
2. **Episodes a site cannot serve: one was found, and the app now looks for it.** `ghostflix.st` plays
   Red Dwarf S1E6 (`FRONTSIDE-MINING.md`), so the app has a working path for the case that started
   this — capture fails on arrowtv → learned/seeded template pass → ghostflix plays. **None of this is
   confirmed on the phone yet**; the log to read is `looking for show <id> on …`, then either
   `Trying its known route <url>` → `played it:`, or one line per site ending in
   `no other site has show <id>`. What is still missing is *coverage*: of 43 curated sites only one
   plays this episode, so a different broken episode may still have nowhere to go. That is the honest
   state of the catalogue, not a bug in the resolver.
3. **Season browsing: done** (see step 0), verified with Playwright, **not yet seen on the phone**. A
   long show (Red Dwarf: 73 rows) is one scroll now; if the list feels slow, `allEpisodes()` fetches
   every season eagerly and could be made lazy per season.
4. **Other sites.** Only arrowtv.net and its clone cinezo.st (cinezo/punkflix player) have been traced
   end to end, and the season API is arrowtv's own shape — other frontsides may expose no `/api/tv-*`
   at all, in which case the DOM list is all there is (`allEpisodes` returns `[]`). 7movies.mn needs a
   real search route; catflix.mov needs a Turnstile token (`cap-token`) and answers nothing without it;
   shuttletv.pk / sweetfox.st / cinelite.st returned no cards for any search URL; atlantic.bz has cards
   but no reachable player; flystream.net has the shows and episodes but serves only IMDb trailers.
   Those five are what a second-site retry has to work with, so it will usually fail fast today.
   `fmhySources.ts` ranks automatically, so the list itself should not need hand-editing.
5. **`MAX_DETAIL_PAGES = 3` / `DEVICE_FRONTSIDES = 3`** are the current on-device limits; a search can
   legitimately need more, at the cost of time.
6. **Remote extractor** still exists (`EXPO_PUBLIC_FMHY_API_URL`, `fmhy-extractor/server.py`). It returns
   plain URLs, not `needsStream` rows, so it still routes to the overlay. If the user ever runs it again,
   port the capture logic (`performance` scan) into `engine.py` so both paths behave the same.
7. Untracked scratch files exist in the repo (`test_*.js`, `7m.html`, `_pbtest/`, `vite*.js`, …). They
   were left alone on purpose. `_commit_msg.txt` is reused as the commit-message buffer.
8. **The search that opens an item is still the slow part** (≈60s budget, 22s per site); the phone log
   showed a search that reached arrowtv and worked, but nothing measures how often it does.

## Files that matter

| File | Role |
| --- | --- |
| `src/services/videoSearch/fmhyWebView.tsx` | hidden browser driver, stream capture + `resolveFmhyStream`, item/episode building, human-check panel |
| `src/services/videoSearch/fmhyScrapeScripts.ts` | every DOM script plus URL helpers (`seasonEpisode`, `isTrailerUrl`, `playerUrlsForHost`, `titleMatches`, `slugId`, `showIdFromUrl`, `withSeasonEpisode`), the season/episode JSON scripts and `RETRY_PLAYER_JS` |
| `src/services/videoSearch/fmhySources.ts` | discovers frontsides from fmhy.net, ranks them by measured score, caches for a day (`CACHE_VERSION`), and holds the learned per-site knowledge (`fmhy-site-records.json`: episode-route templates + ok/bad counts) |
| `src/services/videoSearch/fmhy.ts` | dispatch: remote extractor if configured, otherwise the on-device path |
| `src/services/archiveVideo.ts` | `VideoResult` / `VideoItem` / `Episode` types (`needsStream`), Internet Archive, Commons, downloads |
| `src/app/videos.tsx` | screen: search, item list, native player, in-app overlay fallback, downloads |
