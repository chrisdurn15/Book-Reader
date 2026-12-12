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

Last four commits (newest first):

```
131f7b2 fix(video): draw the human-check panel above the list
c33d9d5 fix(video): re-read a stream whose signature expired
925af00 fix(video): stop one slow frontside from eating the whole search
2eb0a10 feat(video): play a site's stream in the app's own player
```

- `npx tsc --noEmit` clean; `npx expo lint` adds no new findings (one pre-existing `WebView<{}>` warning
  and ~30 pre-existing errors elsewhere in the repo).
- **No native rebuild is needed** for any of this. Everything is JS; the user reloads the dev client.
- **Unverified on a device.** The extraction half is verified against live sites with Playwright (below).
  Native playback of the captured HLS URL with a `Referer` header has not been run on the phone yet —
  that is the first thing to check.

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
3. **Play** (`videos.tsx` → `resolveFmhyStream`): for a `needsStream` row the hidden browser loads the
   page, passes a human check if the site asks for one, opens the player iframe **as the top document**,
   and reads the media request out of `performance.getEntriesByType('resource')`. The app then plays that
   URL in `expo-video` with the header the CDN demands. The hidden browser mutes its players and then
   blanks the page (otherwise you hear a video nobody can see).
4. **Fallback**: if no stream is found, or the player reports an error, the site's own page opens in the
   in-app WebView overlay with the existing watchdog (probe `<video>`, tick-a-check hint, next source).

## Hard-won facts (do not re-derive these)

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

Useful one-off checks:

```powershell
# do the injected scripts still parse?
node --experimental-strip-types -e "const m = await import('./src/services/videoSearch/fmhyScrapeScripts.ts'); new Function(m.MEDIA_SCAN_JS); new Function('return (' + m.READ_DETAIL_JS + ')');"
```

Also note: PowerShell mangles backticks and `$` in inline JS — write script files, and use
`git commit -F file` for messages. `python -c "exec(open(r'…').read())"` also works.

## Known gaps / obvious next steps

1. **Verify native playback on the phone** — the whole point of the last change. If a stream 403s, the
   player now reports an error and the app falls back to the overlay, but the log should say why.
   Check `resolveFmhyStream` gets a hit and that `expo-video` applies `headers` to segments too.
2. **Season browsing.** A show lists only the season its page shows (Red Dwarf: 6 of 73 episodes). The
   site's dropdown lists every season with counts and swaps episodes in place, so a lazy "load season N"
   (`openCard`-style script + a service call + merge in `videos.tsx`) would close this.
3. **Other sites.** Only arrowtv.net (cinezo/punkflix) has been traced end to end. 7movies.mn needs a
   real search route; catflix.mov needs a Turnstile token (`cap-token`) and answers nothing without it.
   `fmhySources.ts` ranks automatically, so the list itself should not need hand-editing — but the
   extraction may need the media-scan or iframe fallback tuned per player family.
4. **`MAX_DETAIL_PAGES = 3` / `DEVICE_FRONTSIDES = 3`** are the current on-device limits; a search can
   legitimately need more, at the cost of time.
5. **Remote extractor** still exists (`EXPO_PUBLIC_FMHY_API_URL`, `fmhy-extractor/server.py`). It returns
   plain URLs, not `needsStream` rows, so it still routes to the overlay. If the user ever runs it again,
   port the capture logic (`performance` scan) into `engine.py` so both paths behave the same.
6. Untracked scratch files exist in the repo (`test_*.js`, `7m.html`, `_pbtest/`, `vite*.js`, …). They
   were left alone on purpose. `_commit_msg.txt` is reused as the commit-message buffer.

## Files that matter

| File | Role |
| --- | --- |
| `src/services/videoSearch/fmhyWebView.tsx` | hidden browser driver, stream capture + `resolveFmhyStream`, item/episode building, human-check panel |
| `src/services/videoSearch/fmhyScrapeScripts.ts` | every DOM script plus URL helpers (`seasonEpisode`, `isTrailerUrl`, `playerUrlsForHost`, `titleMatches`, `slugId`) |
| `src/services/videoSearch/fmhySources.ts` | discovers frontsides from fmhy.net, ranks them by measured score, caches for a day (`CACHE_VERSION`) |
| `src/services/videoSearch/fmhy.ts` | dispatch: remote extractor if configured, otherwise the on-device path |
| `src/services/archiveVideo.ts` | `VideoResult` / `VideoItem` / `Episode` types (`needsStream`), Internet Archive, Commons, downloads |
| `src/app/videos.tsx` | screen: search, item list, native player, in-app overlay fallback, downloads |
