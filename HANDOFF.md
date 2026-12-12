# Handoff — video / "Frontsideo" feature

Written at the end of the session that made frontside streams play in the app's own player.
Read this before touching `src/services/videoSearch/` or `src/app/videos.tsx`.

The two notes in `fmhy-extractor/` (`HANDOFF.md`, `HANDOFF-TESTING.md`) are **stale**: they describe a
native background-task launcher and a Playwright server that no longer exist in the app. The server in
`fmhy-extractor/server.py` still runs and still works, but it is optional (`EXPO_PUBLIC_FMHY_API_URL`)
and the app does not need it.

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
cff9666 feat(video): list every season, and retry a player that found no source
34e1f97 feat(video): log the captured-stream path for the phone
131f7b2 fix(video): draw the human-check panel above the list
c33d9d5 fix(video): re-read a stream whose signature expired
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
   "results" — that was the Red Dwarf → Mentalist/Loki bug.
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
4. **Fallback**: if no stream is found, or the player reports an error, the site's own page opens in the
   in-app WebView overlay with the existing watchdog (probe `<video>`, tick-a-check hint, next source).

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
  found… Retry"* — while the same episode number, minutes later, played. The cinezo player asks
  `q.vidgold.vip` (returns `{"source":null}` for everything from outside the page), `punkflix.net/tv/<id>/<s>/<e>.json`
  (403/404/502 depending on the minute, `media.punkflix.net` signed URLs when it answers) and
  `proxy.yenime.net` / `proxy1.flikhub.net` (CORS-blocked from headless Chromium). So **a failed capture
  is usually transient, not a missing episode**: `RETRY_PLAYER_JS` clicks that Retry button and waits
  again before falling back. The app itself plays the very same `.m3u8` fine.
- **A show's page holds one season only.** Never trust the detail page's episode anchors for anything but
  the URL shape; `/api/tv-seasons` + `/api/tv-episodes` (see step 0) is the complete list. The same JSON
  rescues a page that rendered no list at all — that is what made a real 3-episode show show up as one
  "Open on arrowtv.net" row.
- **The stream is never in the DOM.** Players use hls.js: the URL only ever appears as a network request.
  Resource timing is the way to see it. `READ_DETAIL_JS` can never return it.
- **The CDN requires a Referer.** For `media.punkflix.net` (the cinezo player behind arrowtv.net):
  403 with no Referer or with the frontside's own Referer, **200 with `Referer: https://player.cinezo.live/`**
  — master playlist, variant playlists and `.ts` segments all. So `expo-video`'s `VideoSource.headers`
  (`{ Referer: origin }`) is what makes native playback possible. iOS sends it via
  `AVURLAssetHTTPHeaderFieldsKey` (`node_modules/expo-video/ios/VideoAsset.swift`).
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
   `[fmhy] stream is playing`) — the CDN does honour `VideoSource.headers` for segments. What is left
   is the *transient* failure: when the player's backends all refuse in one window the app falls back to
   the site's page. `RETRY_PLAYER_JS` now asks the player again first, but that path is **not yet
   confirmed on the phone** — the next log to look for is
   `asked the player to retry its sources` followed by `stream played after a retry`.
2. **Season browsing: done** (see step 0), verified with Playwright, **not yet seen on the phone**. A
   long show (Red Dwarf: 73 rows) is one scroll now; if the list feels slow, `allEpisodes()` fetches
   every season eagerly and could be made lazy per season.
3. **Other sites.** Only arrowtv.net (cinezo/punkflix) has been traced end to end, and the season API is
   arrowtv's own shape — other frontsides may expose no `/api/tv-*` at all, in which case the DOM list is
   all there is (the code handles that: `allEpisodes` returns `[]`). 7movies.mn needs a real search
   route; catflix.mov needs a Turnstile token (`cap-token`) and answers nothing without it.
   `fmhySources.ts` ranks automatically, so the list itself should not need hand-editing — but the
   extraction may need the media-scan or iframe fallback tuned per player family.
4. **`MAX_DETAIL_PAGES = 3` / `DEVICE_FRONTSIDES = 3`** are the current on-device limits; a search can
   legitimately need more, at the cost of time.
5. **Remote extractor** still exists (`EXPO_PUBLIC_FMHY_API_URL`, `fmhy-extractor/server.py`). It returns
   plain URLs, not `needsStream` rows, so it still routes to the overlay. If the user ever runs it again,
   port the capture logic (`performance` scan) into `engine.py` so both paths behave the same.
6. Untracked scratch files exist in the repo (`test_*.js`, `7m.html`, `_pbtest/`, `vite*.js`, …). They
   were left alone on purpose. `_commit_msg.txt` is reused as the commit-message buffer.
7. **The search that opens an item is still the slow part** (≈60s budget, 22s per site); the phone log
   showed a search that reached arrowtv and worked, but nothing measures how often it does.

## Files that matter

| File | Role |
| --- | --- |
| `src/services/videoSearch/fmhyWebView.tsx` | hidden browser driver, stream capture + `resolveFmhyStream`, item/episode building, human-check panel |
| `src/services/videoSearch/fmhyScrapeScripts.ts` | every DOM script plus URL helpers (`seasonEpisode`, `isTrailerUrl`, `playerUrlsForHost`, `titleMatches`, `slugId`, `showIdFromUrl`, `withSeasonEpisode`), the season/episode JSON scripts and `RETRY_PLAYER_JS` |
| `src/services/videoSearch/fmhySources.ts` | discovers frontsides from fmhy.net, ranks them by measured score, caches for a day (`CACHE_VERSION`) |
| `src/services/videoSearch/fmhy.ts` | dispatch: remote extractor if configured, otherwise the on-device path |
| `src/services/archiveVideo.ts` | `VideoResult` / `VideoItem` / `Episode` types (`needsStream`), Internet Archive, Commons, downloads |
| `src/app/videos.tsx` | screen: search, item list, native player, in-app overlay fallback, downloads |
