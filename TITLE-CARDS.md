# Title cards per streaming service: catalogue data only

> **Status: §3b implemented, §2 deliberately not.** The Videos home now has four service shelves —
> *Popular on Netflix / Prime Video / Disney+ / Apple TV+* — each a horizontal rail of twenty posters, built
> from `GET /3/discover/{tv|movie}?with_watch_providers=<id>&watch_region=US&sort_by=popularity.desc`.
> Verified live: 10 shelves, 20 items each, and NCIS appears under both Netflix and Disney+, which §6 says is
> information rather than a bug.
>
> **JustWatch was skipped on purpose**, and the reason is in `CARD-TO-PLAYBACK.md` §1: a TMDB discover card
> carries the **TMDB id**, which is exactly the key the resolvers speak, so tapping one is a free join to an
> episode list. A JustWatch card carries a node id (`ts287292`) and would need a title+year lookup first —
> and §8.2 names that lookup as the one place a remake can be matched by mistake. The ranking JustWatch
> offers is nicer; the free join is worth more.
>
> Also not built: per-title "where to watch" (§3c), TMDB provider logos for shelf headers (§3a), and the
> JustWatch attribution line. `watch_region` is fixed to US until the device locale is read.

Yes — two keyless APIs answer this, and they answer *different* questions. Nothing here fetches video;
it is all metadata (title, year, poster, score, genres). Nothing was implemented: this is the recipe file.

Measured 2026-12-13 from plain HTTP, no browser. Probes in `C:\Users\Chris\pb\` (`service_cards*.py`,
`justwatch*.py`, `moviebox_rails.py`).

---

## 1. The two sources, and which question each answers

| Source | Metric | Answers |
| --- | --- | --- |
| **JustWatch GraphQL** | their own per-service popularity ranking (aggregated demand/availability) | *"what is popular **on Netflix US** right now"* |
| **TMDB mirror** (`db.wecollege.net/3`) | TMDB popularity, filtered to titles **available on** that service | *"popular titles **carrying** a Netflix logo"* + categories + regions |

They are not interchangeable, and the difference matters: the TMDB filter can return the same show under
several services (a title available on both Hulu and Disney+ appears in both lists), while JustWatch ranks
*within* one service. Use JustWatch for the shelf header "Popular on Netflix", TMDB for "Netflix comedies"
and for anything that needs genres.

---

## 2. JustWatch — per-service ranked lists (verified)

```http
POST https://apis.justwatch.com/graphql
Content-Type: application/json
Origin: https://www.justwatch.com
Referer: https://www.justwatch.com/

{"query":"query { popularTitles(country: US, first: 20, sortBy: POPULAR,
  filter: { packages: [\"nfx\"], objectTypes: [SHOW] }) {
  edges { node { id objectType content(country: US, language: en) {
    title originalReleaseYear posterUrl fullPath } } } } }"}
```

Verified output (`first: 4`, `US`, `POPULAR`):

| Package | Service | Top of the list |
| --- | --- | --- |
| `nfx` | Netflix | FROM (2022), The Body (2026), Yellowjackets (2021), Black Doves (2024) |
| `amp` | Prime Video | Blade Runner 2099 (2026), Yellowjackets (2021), The Rings of Power (2022), … |
| `dnp` | Disney+ | VisionQuest (2026), Only Murders in the Building (2021), Grey's Anatomy (2005), … |
| `atp` | Apple TV+ | Nocturne (2026), 12 12 12 (2026), Stick (2025), Slow Horses (2022) |
| `hlu` | Hulu | Percy Jackson and the Olympians (2023), The Lowdown (2025), The Circle (2026), … |
| `mxx` | Max | The Gilded Age (2022), War (2026), South Park (1997), Abbott Elementary (2021) |
| `pmp` | Paramount+ | MobLand (2025), Cupertino (2026), Tulsa King (2022), Tracker (2024) |
| `pcp` | Peacock | DIG (2026), The Good Daughter (2026), The Rainmaker (2025), Crystal Lake (2026) |
| `nfx` + `MOVIE` | Netflix films | Obsession (2026), A Most Violent Year (2014), LA BOLA NEGRA (2026), … |

- `objectTypes`: `[SHOW]`, `[MOVIE]`, or `[MOVIE, SHOW]`.
- `sortBy`: **`POPULAR`** and **`TRENDING`** both answer 200 (and differ — `TRENDING` on Netflix leads with
  Percy Jackson). `RELEASE_YEAR` exists (the API named it in a validation error). Anything else is a 422
  that names the nearest valid value, which is how these were found.
- `country`: `US`, `GB`, `JP`, … any JustWatch country.
- `packages` is a list, so `["nfx","dnp"]` should union them (not exercised).
- **Posters** come as a template, `/poster/344518661/{profile}/from.{format}`, and resolve against
  `https://images.justwatch.com`:

| Profile / format | Result |
| --- | --- |
| `{profile}=s166`, `{format}=jpg` | `206 image/jpeg` |
| `{profile}=s332`, `{format}=webp` | `206 image/webp` |

So a card image is `https://images.justwatch.com` + `posterUrl` with `{profile}` → `s166` (grid) or
`s332` (large), `{format}` → `jpg`.
- `fullPath` (`/us/tv-show/from`) gives a web link, and `id` (`ts287292`) is the node id.

**Not proven:** filtering by genre here. `genres: ["comedy"]` and `["COMEDY"]` both answered **200 with an
empty list** (not an error), so the filter exists but takes a different value space, and schema
introspection is disabled (`__type` returns empty). Use TMDB for categories instead of guessing.

**Also not available:** Netflix's own Top-10 JSON. `netflix.com/tudum/top10/data.json` is 404 and the pages
are a Next.js shell — do not build on it.

---

## 3. TMDB mirror — availability, categories, regions (verified)

All keyless through `https://db.wecollege.net/3` (see `SOURCE-API-LIST.md`).

### 3a. The services, with ids and logos

```http
GET /3/watch/providers/tv?watch_region=US&language=en      → 296 providers, each {provider_id, provider_name, logo_path}
GET /3/watch/providers/movie?watch_region=US&language=en
```

Ids seen in that live list: **Netflix 8 · Prime Video 9 · Hulu 15 · Disney Plus 337 · Apple TV 350 ·
HBO Max 1899 · Crunchyroll 283 · Paramount+ Premium 2303 · Peacock Premium 386 · BritBox 151**, plus the
channel variants (`HBO Max Amazon Channel 1825`, `Paramount+ Essential 2616`, `Netflix Standard with Ads
1796`, …). `logo_path` is a TMDB image — a real service logo for the shelf header.

### 3b. Top titles per service, per region, per category

```http
GET /3/discover/tv?with_watch_providers=8&watch_region=US&sort_by=popularity.desc&language=en
GET /3/discover/movie?with_watch_providers=8&watch_region=US&sort_by=popularity.desc
GET /3/discover/tv?with_watch_providers=8&with_genres=35&watch_region=US&sort_by=popularity.desc
GET /3/discover/tv?with_watch_providers=8&watch_region=US&sort_by=vote_average.desc&vote_count.gte=200
```

Verified: 20 results each, with `id`, `name`/`title`, `first_air_date`/`release_date`, `poster_path`,
`vote_average`, `genre_ids`.

- **`watch_region` is honoured** — `US`, `GB` and `JP` returned different first page ordering (GB led with
  *Law & Order: SVU* and *Raw*; JP with *Doraemon* alongside it).
- **`sort_by=vote_average.desc&vote_count.gte=200`** is the closest thing to "best on the service" without
  any ranking data of JustWatch's kind.
- Genres are numeric (`35` comedy, `18` drama, `10765` sci-fi/fantasy, `16` animation, `80` crime, …), and
  `/3/genre/tv/list` returns the ids with names.

### 3c. Where one title streams (per-title, per-region)

```http
GET /3/tv/326/watch/providers        → results.US.flatrate = [{provider_name:"Amazon Prime Video"}, …], link, and 11 regions
GET /3/movie/603/watch/providers     → 103 regions
```

That is how a card can say "on Prime Video / BritBox" — or the shelf can be inverted from it.

---

## 4. MovieBox's own shelves (a third flavour: editorial)

`GET https://h5-api.aoneroom.com/wefeed-h5api-bff/home-v2?host=movieboxhd.net` (348 KB) returns:

- `platformList`: **10 names** — Netflix, PrimeVideo, Disney, AppleTV, Viu, Hulu, Zee5, Vivamax, Hoichoi, …
  each only `{name, uploadBy}`. This is *credit metadata for who maintains a rail*, **not a filter**:
  `?platform=netflix` returns the identical payload, and `/subject/list?platform=` is 404.
- `operatingList`: **13 curated rails**, each `{type, position, title, subjects, banner, opId, url,
  liveList, filters}` — the `subjects` are title cards (subjectId, title, cover with blurHash), i.e. the
  "Trending Anime / Western Series / K-Drama" shelves already seen in the app.

So MovieBox gives *someone else's curation* (useful for a "Picked for tonight" shelf) but it cannot answer
"Netflix's top shows" — for that use §2 or §3.

---

## 5. What a card needs, per source

| | JustWatch | TMDB mirror | MovieBox rails |
| --- | --- | --- | --- |
| Title | `content.title` | `name` / `title` | `title` |
| Year | `content.originalReleaseYear` | `first_air_date` / `release_date` | `releaseDate` |
| Poster | `images.justwatch.com` + `posterUrl` (`{profile}`=s166, `{format}`=jpg) | `image.tmdb.org/t/p/w342` + `poster_path` | `cover.url` (+ `blurHash`, `avgHueLight`) |
| Score | — | `vote_average` | `imdbRatingValue` |
| Genres | — | `genre_ids` (+ `/3/genre/*/list`) | `genre` string |
| Kind | `objectType` (`SHOW`/`MOVIE`) | which endpoint you called | `subjectType` |
| Link | `fullPath` on justwatch.com | — (the id is the link target) | `detailPath` |

A shelf therefore needs no per-source special casing beyond the image URL builder:
`posterUrl(source, item, size)`.

---

## 6. Practical rules

- **Cache**: JustWatch `POPULAR` shifts constantly — 1 h for the top shelf, 6 h otherwise. TMDB discover is
  a daily list (24 h) except `trending`, which is 30 min.
- **Rate**: one GraphQL POST per service per refresh; that is 9–12 requests for a full "services" screen.
  Do not loop it per card.
- **Attribution**: JustWatch's data is theirs; a "Popular on Netflix" header with a small *data by
  JustWatch* line is the honest thing to render, and TMDB's terms ask for the same for their images.
- **Two services, one title**: dedupe within a shelf by `id`/title+year, but do *not* dedupe across shelves —
  a show being on both Hulu and Disney+ is exactly what the shelves are for.
- **The metric is a proxy, never "viewers"**. Neither source publishes viewer counts. Label shelves
  "Popular" / "Trending" / "Highly rated", never "Most watched this week" unless the number comes from the
  service itself (and only Netflix ever published that, via an HTML page).
- **Region**: pick one from the device locale, fall back to `US`. Both sources need it explicitly; neither
  infers it from the IP reliably.

---

## 7. If this gets built (still read-only)

One module, two fetchers, one card type:

```ts
// src/services/cards.ts
type CardKind = 'show' | 'movie';
type TitleCard = {
  id: string; kind: CardKind; title: string; year?: string;
  poster: string; score?: number; genres?: number[];
  source: 'justwatch' | 'tmdb' | 'moviebox';
  deeplink?: string;
};

shelfForService(service, { country, kind, sort }): Promise<TitleCard[]>   // JustWatch
shelfByGenre(service, genreId, { country, kind }): Promise<TitleCard[]>   // TMDB discover
servicesWithLogos({ country }): Promise<{ id, name, logo }[]>             // TMDB providers
```

- The service list and its logos come from TMDB (`/3/watch/providers/*`), the *ranking* from JustWatch.
  Keep them separate; do not try to make one source do both.
- Shelves for the Movies & TV home (per `VIDEOS-HOME-SPEC.md`): "Popular on Netflix", "Trending on Prime",
  "Highly rated on Apple TV+", "Comedy on Disney+" — each a horizontal rail of the same `PosterCard`.
- Tapping a JustWatch card has no TMDB id. That is the one join needed: search TMDB by
  `title + year` (or use `fullPath`'s slug) before showing an episode list. Everything else (the shelf) is
  metadata-only and needs no join.

---

## 8. Gaps and honest limits

1. **No viewer numbers exist** in either API. "Top 10 on Netflix" as Netflix publishes it is an HTML page
   with no JSON endpoint (verified 404); scraping it is a different, brittle job.
2. **JustWatch genre filtering is unproven** (§2). Categories go through TMDB.
3. **No service logo from JustWatch** in the same query; take logos from TMDB's provider list.
4. **`popularTitles` needs a package code**, and codes are service-internal (`nfx`, `dnp`, `atp`, …). They
   can change; treat them as data and log a 200-with-empty as "code retired", the same way
   `SOURCE-ROTATION.md` handles dead mirrors.
5. **Nothing here is a stream** — and that is the point of the request; no playback path was touched.
6. Poster licences belong to the services/TMDB/JustWatch; this is a metadata display question, not a
   distribution one.
