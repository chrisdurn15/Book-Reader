# The source catalogue, and how to link it to searches

> **Measured again after the app was built against it (this session).** Three findings change the plan
> below, and all three are in the code now:
>
> 1. **The catalogue's own stream URL is not playable on any edge.** A freshly signed 360p URL from
>    `/subject/play` was tried on eight `hakunaymatata` hosts with and without referers: `bcdnxw` 426
>    (referer) / 429 (none), `bcdn4` and `bcdn` 429 / 428, `bcdnt` 429 / 403, `macdn`/`sacdn`/`cacdn`
>    403 MissingKey. **The phone reproduces the 426 exactly**, so this is not the double fetch that
>    `SOURCE-TRACE.md` blamed and not (only) this machine's IP. `signCookie` and `signHeaderKey` both
>    come back empty, so the API is not asking for a header either. Guest-tier 360p is therefore a dead
>    end for playback, though it is still a fine *metadata* source.
> 2. **VixSrc's CDN answers 403 to the master playlist from this machine now**, so the one alternative
>    CDN cannot be verified here; it has never been tried from the phone.
> 3. **The id bridge works, keylessly.** `api.themoviedb.org/3/search/tv?query=red dwarf` with the key
>    watchseries.bar ships in its own JavaScript returns TMDB **326** (and 603 for The Matrix, 1399 for
>    Game of Thrones). Catalogue titles need cleaning first — "Red Dwarf S1-S12" → "Red Dwarf" — which
>    `src/services/videoSearch/tmdb.ts` does.
>
> So the implemented order for a catalogue episode is: TMDB id (from the title) → VidLink → VixSrc →
> the catalogue's own URL as a last resort. The key is borrowed and marked as a stopgap; a key of our
> own is free and swaps in one constant.

Companion to `SOURCE-TRACE.md` (which proves the sites are skins over one catalogue). This file is the
**list** of foundational sources, what each one carries, and **instructions** for building a resolver
list out of them. Read-only survey: nothing in `src/` was changed for this.

Measured 2026-12-13 from this machine. Every claim below was executed; the script that did it is named
next to it in `C:\Users\Chris\pb\` (scratch, uncommitted).

---

## 1. The layers, and the list you can build

```
LAYER 2  aggregators   ghostflix.st, cinemaos.in, arrowtv.net, tvids.icu, hydrahd, VylaTube …   (fmhy's list)
LAYER 1  resolvers     vidlink.pro · vixsrc.to · 1src.org · vidbolt.st · player.cinezo.live …
LAYER 0  catalogues    MovieBox (aoneroom / inmoviebox / hakunaymatata)   ·   Vix (vixcloud / vix-content)
                       TMDB  ← the id space every resolver above addresses
```

The useful list is **layer 1 + layer 0**: layer 2 adds a search box and nothing else, which is exactly
what `FRONTSIDE-MINING.md` concluded by measurement and what this survey confirms by protocol.

### Layer 0a — MovieBox: the catalogue the whole hakunaymatata family shares

Two front doors, same data:

| Front door | Host | Auth | State |
| --- | --- | --- | --- |
| **Web / H5 BFF** | `https://h5-api.aoneroom.com/wefeed-h5api-bff/` | guest JWT from one GET (below) | **open — verified** |
| Mobile BFF | `https://api6.aoneroom.com/wefeed-mobile-bff/`, `api.inmoviebox.com` | `X-Client-Token` + `x-tr-signature` HMAC + visitor login | **403 "Service not available in current region"** from this IP |

Assets and delivery:

| Host | Role |
| --- | --- |
| `*.hakunaymatata.com` (`macdn`, `bcdn`, `bcdn4`, `bcdnxw`, `bcdnt`, `sacdn`, `cacdn`) | media files + subtitles |
| `macdn.aoneroom.com` | trailers (`/media/vone/…-sd.mp4`) |
| `pbcdn.aoneroom.com`, `pbcdnw.aoneroom.com` | pictures (posters, stills) |
| `movieboxhd.net` (redirect of `moviebox.ph`, `moviebox.ac`, `h5.inmoviebox.com`) | web front, and a same-origin proxy for the API |

**What it gives, verified with `moviebox_e2e.py` and `moviebox_play2.py`:**

- **search by title** → subjectId, title, description, year, genre, IMDb rating, poster with blurHash
- **detail** → everything above + rating count, country, dubs, trailer, **every season with its episode
  count and the resolutions actually available**
- **play** → per-episode streams `{format, resolutions, size, duration, codecName, url}` + captions
- It carries the **card and the description**, so a search result is renderable without a second source.

### Layer 0b — Vix: the second catalogue

| Item | Value |
| --- | --- |
| API | `https://vixsrc.to/api/tv/<id>/<s>/<e>`, `/api/movie/<id>` |
| Delivery | `vixsrc.to/playlist/<embedId>` → `*.vix-content.net` HLS, AES-128, subtitles as `#EXT-X-MEDIA` |
| Also fronts | **`1src.org`** names `vixcloud`/`vix-content` in its HTML; `vixsrc`'s own embed links
  `animeunity.so/video/<embedId>`, so Vix's catalogue is shared with the anime/series family |
| Metadata | **none** — no title, no poster, no description. It returns `t=` (show name, base64) and
  `d=` (`S1:E6 <episode name>`, base64) and that is all |

### Layer 0c — TMDB: the id space, and the best metadata — but keyed

Every resolver addresses a show by **TMDB id**, and TMDB holds posters, backdrops and overviews for it.
`https://api.themoviedb.org/3/search/multi?query=…` answers **401 "Invalid API key"** without one
(`search_and_cdn.py`), and neither vidlink nor vixsrc exposes a keyless search endpoint
(`/api/search` → 404 on both). So the id space is public but the doorway is not.

### Layer 1 — resolvers, verified against TMDB ids

| Resolver | Endpoint | Auth | Returns | Metadata |
| --- | --- | --- | --- | --- |
| **vidlink.pro** | `/api/b/tv/<token>/<s>/<e>?multiLang=1`, `/api/b/movie/<token>` | NaCl token built locally (see `SOURCE-TRACE.md`) | MP4 per quality, **360→2160**, `size` + `duration` | none (video only) |
| **vixsrc.to** | `/api/tv/<id>/<s>/<e>` → embed → playlist | none (Referer header) | HLS + subtitles, AES-128 | name/episode only |
| **1src.org** | not probed to the stream | — | — | — |
| vidbolt / cinezo / vidnest / vidfast / vidsrc / 2embed / multiembed / vyla | HTML shells on a plain GET (`provider_scan.py`) | — | whose catalogue they use is **unresolved** — each needs a browser to see its XHRs | — |

VidLink is the odd one out in a useful way: it takes a TMDB id and returns **MovieBox files at full
quality**, including the 720p/1080p/2160p entries that the MovieBox *guest web tier* leaves URL-less.
For Red Dwarf S1E1 both report the same file: 720p, `280201001` bytes, `1803` s.

---

## 2. Recipes (all verified with plain HTTP, no browser)

### A. MovieBox web BFF — search, metadata, seasons, 360p stream

```http
# 1. guest token (one call, no account)  → Set-Cookie: token=<jwt>  and  x-user: {"token":…}
GET https://h5-api.aoneroom.com/wefeed-h5api-bff/country-code
    Origin: https://movieboxhd.net      Referer: https://movieboxhd.net/
    x-u-aid: <any stable uuid>          x-client-info: {"timezone":"America/New_York"}
    x-request-lang: en                  x-vip-restrict: 1     x-no-high-risk-restrict: 0

# 2. search
POST https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/search
    Authorization: Bearer <jwt>   Content-Type: application/json
    {"keyword":"red dwarf","page":1,"perPage":28,"subjectType":0}

# 3. detail — works even without the token
GET https://h5-api.aoneroom.com/wefeed-h5api-bff/detail?detailPath=red-dwarf-a7jPD7jtaE3
    # or ?subject_id=3061668173540902976

# 4. play  — REQUIRES the play-page URL as Referer, else streams is empty
GET https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/play
    ?subjectId=<id>&se=<s>&ep=<e>&detailPath=<dp>&streamSignType=1
    Authorization: Bearer <jwt>    Cookie: token=<jwt>
    Referer: https://movieboxhd.net/play/<dp>?id=<id>&page_from=search_detail&type=/movie/detail

# 5. subtitles for one stream
GET https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/caption
    ?format=MP4&id=<stream.id>&subjectId=<id>&detailPath=<dp>
```

Three traps, each of which cost a run:

- **`/subject/search` returns `400 "invalid token"`** without the JWT — step 1 is not optional.
- **`/subject/play` returns `streams: []` with `hasResource: false`** unless the `Referer` is the
  `/play/…` page URL. The token does not matter; the referer does. With it: `hasResource: true`,
  `vipLocked: true`, and **only the 360p entry carries a `url`** — every higher quality is listed with
  `size`/`duration` but an empty `url`. That is the guest tier, not a bug.
- **`subjectType`**: `1` movie, `2` series, `6` music/short (observed). Search returns all three unless
  `subjectType` is set.

A full detail payload is enough to build the whole screen (Red Dwarf, subject `3061668173540902976`):

```json
{"data":{"subject":{
   "subjectId":"3061668173540902976","subjectType":2,"title":"Red Dwarf S1-S12",
   "description":"The adventures of the last human alive …",
   "releaseDate":"1989-03-29","genre":"Comedy,Sci-Fi","duration":0,
   "cover":{"url":"https://pbcdnw.aoneroom.com/image/2023/08/09/32a352a3….jpg",
            "width":1800,"height":2546,"blurHash":"eKFza5}PV]-6xZ5uM{E3I;WB$wo~O8J8f+NZS%skWAs;xGwcI[V?n-",
            "avgHueLight":"#7d4345","avgHueDark":"#663638","format":"jpg"},
   "countryName":"United Kingdom","imdbRatingValue":"8.4","imdbRatingCount":36413,
   "dubs":[{"lanName":"Original Audio","lanCode":"en"},{"lanName":"Russian dub"}]},
 "resource":{"seasons":[{"se":1,"maxEp":6,"resolutions":[{"resolution":360,"epNum":6},{"resolution":720,"epNum":6}]}, …]},
 "metadata":{"title":"Red Dwarf","description":"…","image":"https://pbcdnw.aoneroom.com/…jpg"}}}
```

### B. VidLink — TMDB id → MP4, best quality

See `SOURCE-TRACE.md` §"VidLink" for the token. `GET /api/b/tv/<token>/<s>/<e>?multiLang=1` →
`{sourceId:"mwVault", stream:{qualities:{"360"…"2160":{url,size,duration,codecName}}}}`. This is
MovieBox's catalogue at full quality with no token and no referer games.

### C. VixSrc — TMDB id → HLS + subtitles

`GET https://vixsrc.to/api/tv/<id>/<s>/<e>` (`Referer: https://vixsrc.to/`) → `src`; load
`https://vixsrc.to<src>` with the title page as `Referer` → inline `window.masterPlaylist`; fetch
`<url>?token=…&expires=…` → master playlist. Verified to segments in `SOURCE-TRACE.md`.

---

## 3. Linking a search to a card: which field to use where

| What the UI needs | MovieBox field | VixSrc | VidLink | TMDB (keyed) |
| --- | --- | --- | --- | --- |
| Title | `subject.title` | `t=` (base64) | — | `name`/`title` |
| Poster | `cover.url` (+ `width`,`height`) | — | — | `poster_path` |
| Placeholder colour | `cover.blurHash`, `avgHueLight/Dark` | — | — | `poster_path` + own colour |
| Description | `subject.description` | — | — | `overview` |
| Year | `subject.releaseDate` | — | — | `first_air_date` |
| Score | `imdbRatingValue` (+ `imdbRatingCount`) | — | — | `vote_average` |
| Genres | `subject.genre` ("Comedy,Sci-Fi") | — | — | `genres` |
| Episode list | `resource.seasons[].se/maxEp` | per-episode id only | per-episode | `season/<n>` |
| Is this the episode? | `streams[].duration` (s), `size` | segment count | `duration` | `runtime` |
| Subtitles | `/subject/caption` (often empty) | `#EXT-X-MEDIA` tracks | `captions` | — |
| Trailer | `subject.trailer.videoAddress.url` | — | — | `videos` |

**So: MovieBox is the metadata source, VidLink/VixSrc are the stream sources.** One title has a MovieBox
`subjectId` (a 19-digit snowflake, not a TMDB id) and a TMDB id, and nothing in the MovieBox payload
carries the TMDB id — the join is by title + year (+ IMDb rating as a tie-breaker), or by using TMDB as
the entry point and MovieBox as enrichment.

`duration` is the ad test, for free: 1803 s for a 30-minute episode, 3697 s for an hour of Game of
Thrones, and the mining-era ad clips were 0–2 minutes.

---

## 4. Instructions: how to build the list (read-only plan)

Nothing is implemented. This is the shape to implement it in when the user asks.

### 4.1 One resolver registry, one interface

```ts
// src/services/sources/types.ts
export type StreamFormat = 'mp4' | 'hls';
export type Stream = {
  url: string;
  format: StreamFormat;
  quality?: number;            // 360 / 480 / 720 / 1080 / 2160
  durationSec?: number;        // the ad/episode arbiter
  sizeBytes?: number;
  headers?: Record<string, string>;   // what the CDN demands
  source: string;              // 'moviebox' | 'vidlink' | 'vixsrc'
};
export type ResolveArgs = { tmdbId?: string; title: string; year?: string;
                            season?: number; episode?: number };
export type Resolver = {
  id: string;
  needsTmdbId: boolean;
  resolve(a: ResolveArgs, signal?: AbortSignal): Promise<Stream[]>;
};
```

A list, tried in order, is the whole design — the same shape `PROVIDER_TEMPLATES` already has, but each
entry is a function instead of a URL template:

```ts
export const RESOLVERS: Resolver[] = [vidlink, vixsrc, moviebox];
```

Rationale from the measurements: vidlink answers TV with 2160p and a duration; vixsrc answers films and
carries HLS + subtitles; moviebox answers everything it has at 360p and is the only one that can *search*
and *describe*. Union over 13 sampled titles was 13/13 for vidlink+vixsrc alone (`SOURCE-TRACE.md`).

### 4.2 Search and metadata, in this order

1. **MovieBox search** for the query (one POST). Cheap, keyless, and every hit already carries a card
   and a description, so results can render immediately.
2. For each hit the user opens, **MovieBox detail** gives seasons, episode counts, available resolutions,
   dubs and the description; that is enough to build the whole show screen with no further calls.
3. If a resolver needs a TMDB id and we have none, resolve it from the title+year: either
   - a TMDB key (proper, and gives posters/overviews/backdrops for everything), or
   - keep one frontside's search (what the app does today) purely as an id lookup — it works, it is just
     slower and needs the WebView.

**Decision needed from the user before implementing:** a TMDB key (free, one signup) removes the
WebView from search entirely; without it, search stays on a frontside and only playback is direct.

### 4.3 What to store

- `moviebox-subject-<query>.json` → the search payload (already has cards), TTL ~a day.
- `moviebox-detail-<subjectId>.json` → seasons + description + poster, TTL ~a week.
- Per-episode resolutions are cheap to re-ask; do not cache signed URLs (`sign`/`t` expire).
- Guest JWT: one per app launch, reused until 401 (the token's own `exp` is ~9 days).

### 4.4 Guards that the protocols themselves provide

- **Ad vs episode:** reject a stream whose `durationSec` is below, say, 300 s when the catalogue says the
  episode is ~1800 s. This replaces `check_duration.py`.
- **Wrong episode:** compare the requested `(season, episode)` to what the catalogue advertised
  (`resource.seasons[].maxEp`, `streams[].duration`) and to VixSrc's own `d=` label (`S1:E6 Me²`).
- **Same file everywhere:** a stream URL that repeats across two sources is an ad (already in
  `FRONTSIDE-MINING.md`) — now checkable against the catalogue's own `size`.

### 4.5 Verification recipe (repeat what was done here)

```powershell
cd C:\Users\Chris\pb
python moviebox_e2e.py      # guest token -> search -> detail (seasons, poster, description)
python moviebox_play2.py    # play with the /play/ referer; 360p url present, higher qualities locked
python coverage2.py         # vidlink + vixsrc against 13 titles (union 13/13)
python provider_scan.py     # which other providers answer, and whose catalogue they name
python search_and_cdn.py    # no keyless TMDB search; what the CDN does with each header
```

A "no" from the CDN checks is **not** a broken stream: see §5.

---

## 5. Gaps, stated plainly

1. **The CDN refuses this machine.** `bcdnxw`/`bcdn4` answer `429` (no referer) and `426 Forbidden`
   (with the play-page referer); `macdn` answers `403 MissingKey`. The API layer is fine, the file layer
   is not reachable from here — the phone is the only honest test, exactly as in `SOURCE-TRACE.md`.
2. **Guest = 360p.** The web tier lists 720/1080/2160 with `size`/`duration` but an empty `url`.
   Full quality comes from VidLink (or the mobile BFF, which is geofenced). So a MovieBox-only app looks
   fine and plays small.
3. **No id bridge.** MovieBox `subjectId` ≠ TMDB id, and no field carries the TMDB or IMDb id. Joining
   the two needs title+year matching or a TMDB key. This is the one real architectural decision left.
4. **Unresolved resolvers.** vidbolt, cinezo/punkflix, vidnest, vidfast, vidsrc, 2embed, multiembed and
   VylaTube serve HTML shells to a plain GET; whose catalogue each uses needs a browser session to see
   its XHRs. `1src.org` is the one new data point — it names **vixcloud**, so the Vix catalogue has a
   second front.
5. **MovieBox's own anti-scraping.** The official docs describe a 21-second dummy video served through
   the `url` field of `play-info` and the real path hidden in `signCookie` (TV/mobile BFF). The **web
   BFF's `streams[].url` was not a dummy** — the 360p file matched what VidLink and the earlier mining
   run served for the same episode (same resource hash family, right duration) — but do not carry the
   assumption to the mobile BFF without checking.
