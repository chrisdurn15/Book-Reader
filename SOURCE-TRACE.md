# Where the frontsides get their videos — traced to the source

Written after tracing the fmhy "streaming sites" down through their players to the actual catalogue.
Read this before touching `resolveFmhyStream()` or the hidden-WebView capture: **the video can be
resolved with two plain HTTP requests, no browser and no player.**

> **Status: implemented.** `src/services/videoSearch/resolvers.ts` holds both resolvers, and
> `resolveFmhyStream()` now tries them **before** the hidden browser: given a page URL it reads the
> TMDB id and the episode number out of it, asks VidLink then VixSrc, and only falls back to the WebView
> capture when no provider answers (a site that carries no id at all — hydrahd is the current case).
> Verified live from this machine: VidLink returns `bcdn4…/resource/761a1de7….mp4`, `size 251878356`,
> `duration 1769`; VixSrc returns `vixsrc.to/playlist/707542?cf=1&token=…&expires=…`. Films resolve
> through VixSrc (The Matrix → `playlist/214325`).
>
> **This is also the answer to the 429.** The phone's player was refused because the capture had
> already fetched the same file with the same signature — two requests from one address, and the CDN
> counts them (measured here: `428` with no Referer, `429` with any of `movieboxpro.app`,
> `vidlink.pro`, `vixsrc.to`). Resolving through the API means the player's own fetch is the only one.
>
> Two things found by running it rather than reading it: the token service refuses a bare fetch UA
> (send a browser one), and the embed writes its keys quoted (`'token': '…'`), so a naive `token:`
> regex never appends the token and the master playlist then 403s.
>
> Still open: the token is built by a third-party service (`enc-dec.app`) rather than locally. Doing the
> NaCl secretbox in the app removes that dependency and is the documented key and format below.
> Getting the TMDB id (point 1 under "What it does not solve") is unchanged.

Everything below was measured from this machine on the dates in the commit that added this file.
Scratch scripts live in `C:\Users\Chris\pb\` (`vidlink_crypto.py`, `coverage2.py`, `vixsrc_e2e.py`,
`cdn_*.py`) — they are not committed.

## The answer: it is one onion, and the middle layer is MovieBox

```
fmhy site (ghostflix.st, cinemaos.in, arrowtv.net, …)
   └── aggregator / player  (vidlink.pro, vidbolt.st, player.cinezo.live, vixsrc.to, vidnest, …)
          └── catalogue      MovieBox Pro  ("mwVault"; api6.aoneroom.com, api.inmoviebox.com)
                 └── CDN     *.hakunaymatata.com  (macdn, bcdn, bcdn4, bcdnt, sacdn, cacdn)
```

The proof is not an inference, it is the same file hash behind different sites. Red Dwarf S1E6
(TMDB show 326, season 1, episode 6) is served as **resource `761a1de79873587f9f7c419e480e0ff3`,
251,878,356 bytes, 1769 s (29.5 min)** by all of these:

| Path | Stream host |
| --- | --- |
| `vidlink.pro/tv/326/1/6` (API, today) | `bcdn4.hakunaymatata.com/resource/761a1de7….mp4` |
| `ghostflix.st/play?id=326&type=tv&season=1&episode=6` (mining run) | `macdn.hakunaymatata.com/resource/761a1de7….mp4` |
| `cinemaos.in/watch/tv/326?season=1&episode=6` (mining run) | `bcdnt.hakunaymatata.com/resource/761a1de7….mp4` |

Three "different" sites, three CDN hostnames, **one catalogue**: the hash, the byte length and the
duration agree. Different hosts are edges of the same distribution, not different sources.

Two confirmations that the layer under the players is MovieBox:

- VidLink's own API names it: `{"sourceId":"mwVault", …}`. "mwVault" is MovieBox's vault.
- MovieBox's Android BFF is publicly documented (`moviebox-internal-api`); it lists exactly these
  hosts as its media CDNs — `macdn.hakunaymatata.com` (streams), `cacdn.hakunaymatata.com`
  (subtitles), `sacdn2.hakunaymatata.com` (DASH), `api6.aoneroom.com` (API) — and its own movie
  pages (`ailok.pe/info/…`) are what VidLink returns for films it cannot resolve directly.

So "find a common source" is answered: **there is one**, and both the players and the fmhy sites are
skins over it. The useful corollary is that the sites add nothing but a search box: any provider that
speaks MovieBox by TMDB id reaches the same files.

## The two resolvers that need no browser (verified)

Both were run with plain `urllib`, no Playwright, no WebView. Neither needs a captcha, a search box,
a detail page or an episode list.

### 1. VidLink (`vidlink.pro`) — direct MP4 qualities, and the best fit for TV

Two GETs per episode:

1. **Token.** `base64url( nonce[24] = zeros ‖ poly1305_tag[16] ‖ ciphertext )`, where the ciphertext is
   NaCl `crypto_secretbox` (XSalsa20-Poly1305) over `"<tmdbId>" ‖ be64(unixNow + 480)` with
   key `c75136c5668bbfe65a7ecad431a745db68b5f381555b38d8f6c699449cf11fcd` and an all-zero nonce.
   A ~90-line pure implementation is in `pb/vidlink_crypto.py`; `tweetnacl`'s `secretbox` does the same
   thing in JS.
2. **API.** `GET https://vidlink.pro/api/b/tv/<token>/<season>/<episode>?multiLang=1` (or
   `/api/b/movie/<token>`) with `Referer`/`Origin: https://vidlink.pro`.

Response shape (trimmed):

```json
{"sourceId":"mwVault","stream":{"id":"primary","type":"file","deliveryType":"…","TTL":…,
  "qualities":{"360":{"type":"mp4","url":"https://bcdn4.hakunaymatata.com/resource/5ceaa4b2….mp4?sign=…&t=…",
                      "size":"85552102","duration":1769,"codecName":"h264","streamId":"…"},
               "720":{"…":"251878356 bytes, 1769 s"}},
  "captions":[…],"playlist":null,"flags":{…}}}
```

- `duration` (seconds) and `size` come back with the URL, so **the ad-vs-episode check is free** —
  no `mvhd` read, no HLS `EXTINF` sum, no E1-vs-E6 comparison. This is what the mining pass had to do
  by hand for every site.
- `stream.playlist` is an HLS alternative when present (null on every title measured here).
- Movies are the weak case: the `url` field for films is sometimes a scraper artifact, not a file
  (`https://ailok.pe/info/The Matrix-79767-480P-h265`, `https://www.fzmovies.net/movie-Fight Club--…`).
  Treat "URL contains a space / is not a media path" as a miss.
- The public service `https://enc-dec.app/api/enc-vidlink?text=<tmdbId>` returns the same token
  (`{"result": "…"}`), so the crypto can be borrowed before it is written — but it is a third party in
  the path and should only ever be the fallback.

### 2. VixSrc (`vixsrc.to`) — HLS with subtitles, and the best fit for films

Three GETs, all plain HTTP:

1. `GET /api/tv/<id>/<s>/<e>` or `GET /api/movie/<id>` (with `Referer: https://vixsrc.to/`)
   → `{"src":"/embed/707542?token=…&t=UmVkIER3YXJm&expires=…&lang=en&skin=vixsrc&d=UzE6RTYgTWXCsg%3D%3D"}`
   The `t` parameter is the show name in base64 and `d` is `"S1:E6 Me²"` — the API itself states what
   episode the id stands for, another free correctness check. Per-episode embed ids are stable.
2. `GET https://vixsrc.to/embed/<embedId>?…` with the parent page as `Referer`. The HTML carries the
   streams inline:
   ```html
   window.streams = [{"name":"Server1","url":"https://vixsrc.to/playlist/707542?cf=1"},
                     {"name":"Server2","url":"https://vixsrc.to/playlist/707542?cf=0"}];
   window.masterPlaylist = {params:{token:'…',expires:'…'}, url:'https://vixsrc.to/playlist/707542'};
   ```
3. `GET <masterPlaylist.url>?token=…&expires=…` → a real master playlist with
   `#EXT-X-MEDIA` subtitle tracks (6 for Dune Part Two) and one variant per rendition
   (`/playlist/<id>?type=video&rendition=1080p&token=…&edge=sc-u18-01`), whose children are AES-128
   encrypted HLS (`#EXT-X-KEY:URI="/storage/enc.key"`, VOD). `expo-video`/AVPlayer handles that
   natively, and the token is in the URL, so **no Referer is needed for the segments**.

**This chain was followed all the way to bytes** (`pb/vixsrc_chain.py`, Red Dwarf S1E6): master 200 →
1 variant + 3 subtitle tracks → child playlist 200 with **328 segments ≈ 29.5 min** → key
`https://vixsrc.to/storage/enc.key` 200 (16 bytes) → first segment **206 `video/mp2t`**. So VixSrc
needs no browser, and its own segment count is the ad-vs-episode proof: an episode is ~29 minutes of
segments, an ad or a trailer is a handful.

The old note that "VixSrc answers 403 on its own embed" was true of a bare embed request: the fix is
one header. `Referer: https://vixsrc.to/` (API) and `Referer: https://vixsrc.to/tv/<id>/<s>/<e>`
(embed) make it answer 200, and everything after that is a normal signed playlist.

### Coverage: the two are complementary

Measured with `pb/coverage2.py`; "ok" = a direct media URL (vidlink) or a master playlist (vixsrc):

| Title | VidLink | VixSrc |
| --- | --- | --- |
| Red Dwarf S1E6 | **720p, dur 1769** | HLS ok |
| Game of Thrones S3E4 | 2160p | HLS ok |
| Arcane S2E3 | 2160p | HLS ok |
| The Simpsons S5E2 | 1080p | HLS ok |
| Rick and Morty S1E1 | 720p | HLS ok |
| Law & Order SVU S1E1 | 480p | HLS ok |
| docu 107487 | **1080p** | miss (404) |
| Demon Slayer S1E1 | **720p** | miss (404) |
| The Matrix | miss (junk url) | **HLS ok** |
| Fight Club | miss (junk url) | **HLS ok** |
| The Dark Knight | miss (junk url) | **HLS ok** |
| The Godfather | miss (junk url) | **HLS ok** |
| Dune Part Two | miss (junk url) | **HLS ok** |

**8/13 + 11/13, union 13/13.** VidLink is a TV resolver, VixSrc a film resolver; trying VidLink then
VixSrc covers everything sampled. The two misses VidLink has are exactly the ones VixSrc lacks, which
is the argument for keeping both rather than picking one.

## What is still unproven, and why it matters

- **The CDN refuses this machine at the moment of writing.** The API layer answers 200, but every
  request to `bcdn4`/`bcdn`/`bcdnxw.hakunaymatata.com` ended `428` (no `Referer`) or
  `429 Too Many Requests` (with one), from Python, from `curl`, and **from headless Chromium too**
  (`performance` entries report `transferSize: 0`, no response body). The edges are `nginx`, not
  CloudFront/Cloudflare, and the whole host — including `/` — answers `428` with `Content-Length: 0`.
  Two readings, both plausible: a per-IP rate limit earned by mining ~250 sites from this address
  (the mining run *did* download 251 MB from `macdn` hours earlier, so it worked recently), or an
  edge rule this machine no longer satisfies. **The phone, on a residential IP, is the test that
  settles it** — the app already sends `VideoSource.headers`, and MovieBox's own clients document
  needing `Referer: https://www.movieboxpro.app/` on the `hakunaymatata` variants.
- **`macdn.hakunaymatata.com` now wants a CloudFront key.** `GET /` → `403 MissingKey` ("Missing
  Key-Pair-Id query parameter or cookie value"), i.e. the mining-era `?Expires=&Signature=` URLs are
  dead and the `?sign=&t=` form on the `bcdn*` edges replaced them. Anything holding an old
  `media.punkflix.net` / `macdn` URL should expect it to expire.
- **Point-of-view, not policy:** the same source means one catalogue, so an episode "no site has"
  is better read as "no resolver answered that minute" — which is what the 429 windows already looked
  like on the phone.

## What this would change in the app

The current playback path is: hidden WebView → drive the site → open the player iframe as the top
document → read `performance.getEntriesByType('resource')` → hand the URL to `expo-video` with a
Referer. Every constraint in `HANDOFF.md` about `window.ReactNativeWebView.postMessage` being
main-frame-only, embeds that stay silent, Retry buttons and ad pop-ups exists **because** the stream is
only ever a network request. The API turns the same information into a JSON response:

```
resolve(tmdbId, season, episode):
  1. POST-less token        (pure JS, tweetnacl)
  2. GET vidlink /api/b/…   → {qualities:{720:{url,size,duration}}}
     ↑ if no usable url
  3. GET vixsrc /api/tv/…   → /embed/<id> → master playlist → HLS (+ subtitle tracks)
  4. play in expo-video with the CDN's Referer, no WebView
```

Cost: ~2 s and two requests, against a 60 s search budget plus a player load today. It also removes
the reason for `needsStream` rows, `RETRY_PLAYER_JS`, the server-menu sweep and the silent-embed
diagnostics.

Two things it does **not** solve, and they are why the WebView should be kept for now:

1. **Getting the TMDB id in the first place.** That is still a search. The frontsides' own search box
   works and is what the app does today; reading `search` from TMDB directly would need a key, and the
   sites embed their own public one in their JavaScript (`watchseries.bar` calls
   `api.themoviedb.org/3/tv/326?…&api_key=…` from the page). Decide that separately.
2. **Season lists.** `/api/tv-seasons` + `/api/tv-episodes` on a frontside (already implemented) or
   TMDB gives the same thing; VidLink's API is per-episode, VixSrc's too.

## Re-running the trace

```powershell
cd C:\Users\Chris\pb
python vidlink_crypto.py     # does a locally built token get a 200 from the API?
python coverage2.py          # both resolvers against 13 titles
python vixsrc_e2e.py         # api -> embed -> playlist -> child -> segment
python cdn_428.py            # what the CDN edge answers, header by header
```

The token is time-boxed (`now + 480`), so a captured token is useless after eight minutes — the app
must build it per request, which is a property of the protocol, not a bug.
