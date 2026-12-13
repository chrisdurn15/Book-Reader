# More APIs and sources — movy.sx and what chasing it turned up

Second survey of foundational sources, following on from `SOURCE-CATALOGUE.md`. Markdown only: nothing
in `src/` was touched. Measured 2026-12-13; scripts in `C:\Users\Chris\pb\` (scratch, uncommitted).

## Headline: the best find is a **keyless TMDB API**

`movy.sx` does call an API, and it is not its own — it calls **`https://db.wecollege.net/3/…`**, which is a
**complete TMDB-compatible API with no key, no login and no rate limit observed**. That closes the biggest
gap in `SOURCE-CATALOGUE.md` §5.3 ("no id bridge; TMDB needs a key").

Found by watching the page (`movy_watch.py`):

```
https://db.wecollege.net/3/tv/326/season/1?language=en
→ {"id":20238,"_id":"5257fe75760ee36aaa74335b","air_date":"1988-02-15",
   "episodes":[{"air_date":"1988-02-15","episode_number":1,"episode_type":"standard","id":4213,…
```

### What it answers (`wecollege_capabilities.py`, all 200, no auth)

| Endpoint | Returns |
| --- | --- |
| `/3/search/multi?query=` | 20 results: `id`, `name`/`title`, `poster_path`, `overview`, `media_type` |
| `/3/search/movie?query=` | same, films only |
| `/3/tv/<id>` | name, `number_of_seasons`, `number_of_episodes`, `poster_path`, `backdrop_path`, `overview`, `tagline`, `seasons[]` |
| `/3/tv/<id>?append_to_response=external_ids,credits,videos` | the above **plus `external_ids`** (IMDb/TVDB) |
| `/3/tv/<id>/season/<n>` | **every episode with name, number, air date, runtime, overview** |
| `/3/movie/<id>` | title, overview, poster/backdrop, runtime, tagline |
| `/3/movie/<id>/credits` | `cast[37]` and crew |
| `/3/find/tt0094535?external_source=imdb_id` | `movie_results[0]`, `tv_results[1]` — **IMDb → TMDB both ways** |
| `/3/discover/movie`, `/3/discover/tv?with_genres=35&sort_by=…` | browses, 20 per page |
| `/3/trending/all/day`, `/3/trending/tv/week` | current charts |
| `/3/genre/movie/list` | `genres[19]` |
| `/3/collection/2344` | franchise with `parts[4]` |
| `/3/person/1215632` | people |
| `/3/tv/1399` (no `language`) | works, defaults fine |

`api.wecollege.net` also resolves but is a different service (Fastify: `{"message":"Route … not found"}`);
only `db.wecollege.net` carries `/3/`. A bare `/` returns `ok`, so the host is alive and cheap to liveness-check.

**Posters:** the payload gives the normal TMDB `poster_path`, so `https://image.tmdb.org/t/p/w500` +
path is the URL — that CDN is keyless. `movy.sx` itself wraps them through `wsrv.nl` (a resizer proxy) for
small cards.

**Why this matters for the app:** a search box no longer needs a frontside, a WebView or a key. One
`GET /3/search/multi?query=` gives the card (`poster_path`), the description (`overview`), the year, the
**TMDB id that vidlink and vixsrc both take**, and `external_ids` gives the IMDb id for a second join.

**Caveat to record honestly:** this is an unaffiliated mirror run by a third party. It is a TMDB proxy, so
treat it exactly like the sites' own embedded keys — usable, unpromised, and worth a fallback. `tv/326`
reported `number_of_seasons=12` while the season list has 13 entries (`season 0` specials), a reminder to
read `seasons[]` rather than trust the count.

## A real TMDB key, found in the wild

`player.smashystream.com` ships the upstream calls in the clear (`provider_catalogue.py`):

```
https://api.themoviedb.org/3/tv/326/season/1?api_key=fb7bb23f03b6994dafc674c074d01761
```

That key **works right now** (`anyembed_probe.py`): `search/multi` 200 (20 results), `tv/326` 200,
`tv/326/season/1` 200, `configuration` 200. So direct TMDB is available without a signup — but it is
somebody else's key, revocable at any moment, and it is the *third* best option behind
`db.wecollege.net` and a key of your own.

## `api.anyembed.xyz` — a new class: attestation-gated

Smashystream's player talks to an aggregator API that is **not** a plain REST call:

```http
GET https://api.anyembed.xyz/api/v1/session                     → 403 {"error":"Forbidden","reason":"invalid_embed_attest"}
GET https://api.anyembed.xyz/api/v1/stream/326/status?is_tv=true&season=1&episode=6
                                                               → 403 {"reason":"missing_session"}
GET https://api.anyembed.xyz/api/v1/stream/326?is_tv=true&season=1&episode=6
                                                               → 403 {"reason":"missing_session"}
```

It wants an **`embed_attest`** — i.e. the provider's own page must vouch for the caller — and then hands
out `{proxy_token, proxy_exp, expires_in:600}`. That is the pattern to recognise: *an API that issues a
short-lived proxy token bound to the embedding page*. It is the same shape as MovieBox's `signCookie` and
VidLink's WASM token, and it means the endpoint is only reachable from that provider's origin — so this is
a **do-not-chase** entry unless the app embeds the provider itself.

## `movy.sx` itself: a TMDB front, not a source

Its page is `/tv/<tmdbId>/<s>/<e>` and `/movie/<tmdbId>`, it renders TMDB metadata — and it has **no
stream**:

- a plain GET returns a 116 KB Next.js shell; `?play=1` and the trailing-slash route both end up
  **redirected to an Amazon ad store page** (`www.amazon.com/stores/page/D24FDA17-…`);
- the only `<video>` on the page is Amazon's ad creative (`m.media-amazon.com/images/S/al-na-…mp4`);
- the only iframe is a YouTube trailer and an Amazon ad frame;
- hosts contacted: `m.media-amazon.com` 141, `s.amazon-adsystem.com` 33, `unibet/unagi.amazon` 24,
  `subduepaler.cyou` (the ad network `FRONTSIDE-MINING.md` already named), `wsrv.nl` for images.

So `movy.sx`'s contribution is its **metadata API**, not its playback. It is also a good example of the
class that costs the app time and returns nothing: TMDB-addressed, ad-monetised, no player.

## The curated provider list, probed

`tmdb-embed-providers` (npm, MIT) publishes 12 TMDB-keyed providers in two tiers with exact URL
templates (`src/providers.ts` fetched via jsDelivr). Probed with `provider_scan2.py` and
`provider_catalogue.py`:

| Provider | Template | Alive? | Whose catalogue |
| --- | --- | --- | --- |
| `vidfast.pro` | `/tv/{id}/{s}/{e}?autoPlay=true` | **200, 84 KB, player markup** | not identified (needs its player's XHR) |
| `vidlink.pro` | `/tv/{id}/{s}/{e}` | **200** | **MovieBox** — proven by its `/api/b/` payload (`SOURCE-TRACE.md`) |
| `vidsrc.to` | `/embed/tv/{id}/{s}/{e}` | 200, 1.4 KB shell | unresolved |
| `2embed.cc` | `/embedtv/{id}&s=&e=` | 200, 8 KB, player markup; **loads `www.2embed.skin`** | unresolved |
| `2embed.skin` | `/embedtv/{id}&s=&e=` | **DNS fails** | — |
| `vidsrc.pm` | `/embed/tv/{id}/{s}/{e}` | **DNS fails** | — |
| `vidsrc.cc` | `/v2/embed/tv/{id}/{s}/{e}` | **522** | — |
| `nontongo.win` | `/embed/tv/{id}/{s}/{e}` | 200, 133 KB | renders **`image.tmdb.org`** posters; its "Source" menu did not yield media |
| `autoembed.co` | `/tv/tmdb/{id}-{s}-{e}` | **DNS fails** | — |
| `moviesapi.to` | `/tv/{id}-{s}-{e}` | **DNS fails** | — |
| `smashystream` | `playere.php?tmdb={id}&season=&episode=` | 200 | **TMDB + `api.anyembed.xyz`** (attestation) |
| `frembed.icu` | `/api/serie.php?id=&sa=&epi=` | **TLS: unable to get local issuer certificate** | — |

Two of the twelve are therefore usable without a browser (`vidlink`, and MovieBox itself), four are dead
as templates, and the rest need a browser and are unproven. That matches the package's own warning:
these rotate.

Earlier scan (`provider_scan.py`) adds: **`1src.org` names `vixcloud`/`vix-content`** — a second front on
the Vix catalogue — and `vidbolt.st`/`player.cinezo.live` present **expired TLS certificates** today
(`SSL: CERTIFICATE_VERIFY_FAILED: certificate has expired`), which is worth knowing before seeding them.

## The list, updated

| # | Source | Kind | Key needed | Gives | Verified |
| --- | --- | --- | --- | --- | --- |
| 1 | **`db.wecollege.net/3`** | TMDB mirror | **none** | search, cards, descriptions, seasons, ids, IMDb join | **yes, all endpoints** |
| 2 | **MovieBox H5 BFF** (`h5-api.aoneroom.com`) | catalogue | guest JWT (1 GET) | search, cards, seasons, 360p streams, captions | **yes** (`SOURCE-CATALOGUE.md`) |
| 3 | **vidlink.pro** `/api/b/` | resolver | NaCl token (local) | MP4 360→2160 with `duration`/`size` | **yes** |
| 4 | **vixsrc.to** `/api/` | resolver | none (Referer) | HLS + subtitles | **yes** |
| 5 | `api.themoviedb.org` | TMDB | key (`fb7bb23f…` works today) | everything TMDB has | key tested 200 |
| 6 | `api.anyembed.xyz` | aggregator | `embed_attest` | proxy token → streams | **locked (403)** |
| 7 | `1src.org` | Vix front | unknown | — | catalogue named only |
| 8 | `vidfast.pro` | resolver | unknown | — | alive, catalogue unproven |
| — | movy.sx | TMDB front | — | **no stream**; use #1 | disproved |

## How to find the next one (repeat the method)

The move that worked here, in order, and worth keeping as a checklist:

1. **`robots.txt` + `sitemap.xml`** — `movy.sx` disallowed `/tv/*/*/` and `?play=`, which told us its
   route vocabulary before a single page load.
2. **Fetch the detail page and grep for hosts**: `https?://[a-z0-9.-]+\.[a-z]+` filtered against
   `media-amazon|adsystem|google` — a page with only ads and an `intro.mp4` has no source.
3. **Watch the page's JSON in a browser** (`page.on("response")`, `content-type: application/json`).
   This is what exposed `db.wecollege.net/3/tv/326/season/1`. Any provider whose metadata call is a
   `/3/` or `/api/v1/` JSON is one request away from being usable.
4. **Grep its JS bundles** for `[0-9a-f]{32}` near `api_key` — that is how the TMDB key surfaced, and
   the same pattern finds Firebase keys and map keys.
5. **Classify the player** by what it asks for: a **signed URL** (MovieBox `sign`/`t`, CloudFront
   `Expires`/`Signature`) is usable directly; a **WASM token** (vidlink `fu.wasm`) is usable if the
   crypto is public; an **attestation** (`embed_attest`, `signCookie`) is not usable without the origin page.
6. **Confirm a stream is the episode**, not an ad: `duration` from the JSON, or the segment count from
   the HLS playlist. Both are free once the API answers.

## What I would build from this (still read-only)

Order by evidence, not by hope:

```
search / cards / descriptions   →  db.wecollege.net/3  (keyless; TMDB ids come back with the card)
episode lists                   →  same  /3/tv/<id>/season/<n>
streams, TV, quality            →  vidlink.pro  (2160p + duration)
streams, films                  →  vixsrc.to   (HLS + subtitles)
fallback stream + subtitles     →  MovieBox H5 BFF (guest 360p, catalogue truth: seasons, resolutions)
never                          →  movy.sx (ads), anyembed (attestation), the four dead templates
```

That is one metadata source and three resolvers, all reached over plain HTTP, with the TMDB id as the
only join key — and no site scraping anywhere in the path.
