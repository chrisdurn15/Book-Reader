# Movies & TV: home deck + one search bar

> **Status: §1 built, §2 not.** `src/services/decks.ts` holds the pool and `videos.tsx` renders it as the
> empty state of the results list — so the screen now opens onto ~20 poster tiles with the shelf named
> above them, and ⟳ re-picks.
>
> The pool as built: `tmdb-trending-day`, `tmdb-trending-week`, `tmdb-popular-movies`, `tmdb-popular-tv`,
> `tmdb-top-rated` (the two top-rated endpoints interleaved), and `live-now` (iptv-org channels, initials
> instead of posters because live has no artwork in `streams.json`). Archive's deck is not built yet — its
> query needs a term or falls back to downloads-desc, which is a different shape from the others.
>
> Measured against the spec's own acceptance test (§8.5): five opens gave five distinct decks —
> `popular films → highest rated → trending today → trending this week → popular shows` — with 20 poster
> items each and no back-to-back repeat. `refreshDeck()` keeps the shelf, as §1.3 requires.
>
> Deliberately not built: the §2 consolidation of three chip rows into one bar with a directory sheet, the
> §3 `PosterCard` component, the §1.6 on-disk deck cache (memory only, so a cold offline open has nothing
> yet), and §1.3's health weighting against `status.json`. The chip rows still work exactly as before, so
> nothing that was working was replaced by a half-built control.

Design + build instructions. **Nothing here is implemented** — no `src/` file has been changed; this is the
spec to build from. Sources named below are the verified endpoints from `SOURCE-API-LIST.md`,
`SOURCE-CATALOGUE.md` and `SOURCE-LIVE.md`.

## The change in one line

Today the screen opens onto three chip rows (Search/Saved · TMDB/Live TV/Frontsideo/Archive/Commons ·
Anything/Shows/Films) and an empty list, which is a menu of choices before any content. Instead: **the
screen opens onto content** — a deck of ~20 popular titles from one randomly-picked source — and the choices
collapse into **one search bar with a dropdown at its end** that selects which directory the search (and
the home deck) comes from.

```
BEFORE                                  AFTER
┌──────────────────────────────┐        ┌──────────────────────────────┐
│ Movies & TV                  │        │ Movies & TV            ⟳     │
│ [Search] [Saved]             │        │ ┌──────────────────────────┐ │
│ [TMDB][Live][Frontsideo]     │        │ │ Search movies & shows │▾│ │
│ [Internet Archive][Commons]  │        │ └──────────────────────────┘ │
│ [Anything][Shows][Films]     │        │  Trending on TMDB · today    │
│ ┌──────────────────────────┐ │        │ ┌────┐ ┌────┐ ┌────┐ ┌────┐ │
│ │ Search movies & shows    │ │        │ │post│ │post│ │post│ │post│ │
│ └──────────────────────────┘ │        │ └────┘ └────┘ └────┘ └────┘ │
│  (empty list)                │        │  …20 cards, scrollable       │
└──────────────────────────────┘        └──────────────────────────────┘
```

---

## 1. The home deck

### 1.1 What a deck is

A deck is `{ id, label, kind, items[20], fetchedAt }`. One deck is chosen on mount and shown as a grid (or
two rows of horizontal rails — see §1.5). Every deck yields **≥20 items with a poster and a short
description**, so the screen never opens into empty space.

### 1.2 The deck pool (all verified keyless)

| Deck id | Label shown | Endpoint | Items | Notes |
| --- | --- | --- | --- | --- |
| `tmdb-trending-day` | "Trending today" | `GET https://db.wecollege.net/3/trending/all/day` | 20 | `id`, `media_type`, `title`/`name`, `poster_path`, `backdrop_path`, `overview`, `vote_average` |
| `tmdb-trending-week` | "Trending this week" | `…/3/trending/all/week` | 20 | same shape |
| `tmdb-popular-movies` | "Popular films" | `…/3/movie/popular` | 20 | no `media_type` — force `movie` |
| `tmdb-popular-tv` | "Popular shows" | `…/3/tv/popular` | 20 | force `show` |
| `tmdb-top-rated` | "Highest rated" | `…/3/movie/top_rated` **and** `…/3/tv/top_rated`, interleaved | 20 | two calls, alternate rows |
| `moviebox-hot` | "Popular on MovieBox" | `GET https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/everyone-search` | 20 | `data.hot[]` grouped by category — take the `Movie` and `Series` groups, 10 each |
| `moviebox-rails` | "Picked for tonight" | `GET …/wefeed-h5api-bff/home-v2?host=movieboxhd.net` | 20 | server-curated rails; flatten the first two rails |
| `archive-most-watched` | "Most watched on the Archive" | `https://archive.org/advancedsearch.php?…&sort[]=downloads%20desc` (already in `archiveVideo.ts`) | 20 | the existing query; it is the one deck that needs no poster guarantee, so drop items without `image` |

**Not deck sources:** `vidlink` and `vixsrc` are resolvers (no search, no list). `api.anyembed.xyz` is
attestation-locked. `movy` is resolver-only (`api.wecollege.net` — refused from the dev network anyway).

When the persisted *directory* is Live TV or Sports, the home deck changes meaning rather than
disappearing:

| Directory | Home deck | Endpoint |
| --- | --- | --- |
| Live TV | 20 channels ("On now") | `https://iptv-org.github.io/api/channels.json` + `streams.json`, ordered by a stable hash so it differs per launch; label from the channel name, art from `logos.json` |
| Sports | today's matches | `GET https://h5-sport-api.aoneroom.com/wefeed-h5api-bff/sport/aggregate-v1` → `data.matchList` (team names, scores, `league`, `status`, team avatars) |

### 1.3 Choosing the deck: random, but not annoying

- **On mount**: pick uniformly from the pool, **excluding the last 3 decks** (kept in memory + storage), so
  two launches never feel identical while the pool is bigger than 4.
- **Stability**: the pick is per mount, not per render. Scrolling, rotating, or pulling the player up must
  not change it. Keep it in `useRef`/state, not in a hook that recomputes.
- **Shuffle affordance**: the ⟳ in the header re-picks immediately and is the only other way it changes.
- **Refresh**: pull-to-refresh re-fetches *the same* deck (new content, same label); the ⟳ changes deck.
- **Health weighting**: read `status.json` (see `SOURCE-ROTATION.md`) and drop decks whose source is
  quarantined; if the pool empties, fall back to `tmdb-trending-day` → `archive-most-watched` → a local
  "Nothing to show" state with the search bar still usable.
- **Failure of the chosen deck**: try one alternate deck from the pool (not the same one), then show the
  header label with an inline "Couldn't load this list — ⟳ for another" instead of an error screen.

### 1.4 Label the source, honestly

The deck header is `"{label} · {source}"`, e.g. `Trending today · TMDB` or `Popular on MovieBox`. The point
of the random deck is variety, so the UI must say where today's list came from — a card the user taps should
never be a surprise about its origin.

### 1.5 Layout

- **Grid, 2 columns, 3:4 poster tiles** (a 20-item deck is 10 rows — one flick). Alternative: 4 horizontal
  rails of 5; keep it only if the rails come from a single deck, because mixing rail sources defeats §1.4.
- Tile: poster, title (2 lines), `year · ★rating`, and a small kind badge (`Movie`/`Show`) when the deck
  reports it.
- No poster → the `blurHash`/`avgHueLight` placeholder (MovieBox supplies both; TMDB decks get a flat
  `#242424` with the title's initials).
- Tap → detail (§4). Long-press → nothing yet; do not invent actions.

### 1.6 Caching

| Deck | TTL | Why |
| --- | --- | --- |
| TMDB trending / popular | 30 min | changes slowly, cheap to refetch |
| MovieBox hot / rails | 60 min | curated by them |
| Archive most-watched | 6 h | expensive query |
| Live channels | 24 h (catalogue), EPG 12 h | the list is stable, the guide is not |
| Sports matches | 2 min while a match is live, 15 min otherwise | it is the one deck that must be fresh |

Persist the last deck **content** (not just the id) so a cold open with no network still shows something
useful, with a "Showing an older list" hint.

---

## 2. One search bar, one dropdown

### 2.1 The control

```
┌───────────────────────────────────────────────┐
│ 🔍  Search movies & shows            [TMDB ▾] │
└───────────────────────────────────────────────┘
```

- The text field is the whole width; the dropdown is a **trailing segment inside the same rounded box**
  (a `Pressable` with the directory label and a ▾), not a separate row of chips.
- Placeholder changes with the directory: `Search TMDB`, `Search MovieBox`, `Filter channels`,
  `Search the Archive`, `Search Commons`, `Filter saved`.
- The dropdown opens a **sheet** (not a native picker) with two sections: **Directory** and **Type**.
  Type is the old Anything/Shows/Films filter — it belongs here, not in a third chip row.

### 2.2 Directories (the dropdown's first section)

| Directory | Needs a query? | Request | Result card has |
| --- | --- | --- | --- |
| **TMDB** (default) | yes | `GET https://db.wecollege.net/3/search/multi?query=<q>` | poster_path, overview, year, type, tmdb id |
| **MovieBox** | yes | `POST https://h5-api.aoneroom.com/wefeed-h5api-bff/subject/search` `{keyword, page:1, perPage:28, subjectType:0}` (guest JWT from `GET /country-code` first) | cover.url, blurHash, description, rating, subjectId |
| **Live TV** | no — filters the channel list | `https://iptv-org.github.io/api/channels.json` filtered by name (client-side) | channel name, logo, category |
| **Sports** | no — filters matches | `…/sport/aggregate-v1` filtered by team/league | team names, avatars, score, status |
| **Frontsideo** | yes | existing fmhy on-device search | site + poster (unchanged) |
| **Internet Archive** | optional | existing `archiveVideo.ts` (no query → `downloads desc`) | item image, title, year |
| **Commons** | yes | existing | image, title |
| **Saved** | no — filters locally | `loadSaved()` | local poster/duration |
| **Downloads** | no | download queue | existing |

Order in the sheet, top to bottom, by how often they answer: TMDB, MovieBox, Frontsideo, Live TV, Sports,
Internet Archive, Commons, Saved (with the active-download count as a trailing badge).

Each row: label + one short line of provenance, e.g. `MovieBox — full catalogue, cards and descriptions` or
`Frontsideo — tries the streaming sites (slower)`. That sentence is the whole reason the user can choose
correctly without knowing the architecture.

### 2.3 Behaviour

- **Persisted choice**: the directory survives app restarts (AsyncStorage), so the screen opens the same way
  the user left it. The home deck follows the directory (§1.2).
- **Debounce 350 ms** on typing for TMDB/MovieBox (they answer in ~0.3–1 s); press-return forces it.
  Frontsideo/Archive/Commons stay **submit-only** — they are slow (frontsideo is a ~60 s budget) and
  typing into them would burn the budget on every keystroke.
- **Enter with an empty query** does nothing (no accidental "search everything").
- **Type filter** applies client-side to TMDB/MovieBox results (`media_type`/`subjectType`) and per-source
  for Frontsideo (`want`), so no query is re-run just to change it — but a changed type re-requests TMDB
  with `include_adult=false` and the matching endpoint when the query is present.
- **Recent searches**: keep 5 per directory, shown when the field is focused and empty, with a "clear" X.
  This replaces the "Saved" tab as the way back to something you were looking at.
- **Cancel**: an ✕ inside the field clears the query and returns to the deck; the deck is not refetched.

### 2.4 Result list

Same grouped `FlatList` as today (saved results, site grouping for frontsideo), with these changes:

- each row keeps its source label, so a mixed history is still legible;
- the empty state names the directory and offers the next best one:
  *"Nothing on MovieBox for that. Try TMDB — it has a poster and a description for everything."*
- a failed directory says which one failed and keeps the deck visible underneath, instead of replacing the
  screen with an error.

---

## 3. Card contents (one component, four shapes)

| Field | TMDB deck/search | MovieBox deck/search | Live channel | Match |
| --- | --- | --- | --- | --- |
| Art | `https://image.tmdb.org/t/p/w342` + `poster_path` | `cover.url` (+ `blurHash`, `avgHueLight`) | `logos.json` url | `team1.avatar` / `team2.avatar` |
| Title | `title`/`name` | `title` | `name` | `"A at B"` |
| Sub | `year · ★vote_average` | `year · ★imdbRatingValue` | `category` + "On now" from EPG | `league · status` (`119–131 Final`) |
| Badge | `Movie`/`Show` from `media_type` | `subjectType` (1 movie, 2 series) | — | — |
| Tap | detail by tmdb id | detail by `subjectId` | play the channel | open the match |

One component, `PosterCard`, with a discriminated `kind`; the screen should not know which source it came
from beyond the label.

---

## 4. Navigation after a tap

```
card ──▶ Detail (one request)
          ├─ TMDB card:        /3/tv/<id>?append_to_response=external_ids,credits  +  /3/tv/<id>/season/<n>
          └─ MovieBox card:    /detail?subjectId=<id>   (seasons, dubs, trailer, description)
        ──▶ Episode list  (grouped by season, as today)
              ──▶ resolve:  vidlink (TV, MP4 + duration)  →  vixsrc (films, HLS)  →  MovieBox (guest 360p)
                    ──▶ expo-video, headers only when the source asks
```

This reuses the existing item/episode/player path; the deck only replaces the *entry point*. Two details
matter for it:

- **A TMDB card has no seasons of its own** — the season list comes from `/3/tv/<id>/season/<n>`, which is
  one request per season. Fetch season 1 first and lazily fetch the rest when the user scrolls past it.
- **A MovieBox card already knows** `resource.seasons[]` (counts + available resolutions) — show that
  immediately and let the episode request fill in names.

---

## 5. Screen states and the copy for them

| State | What is on screen |
| --- | --- |
| Deck loading (first open) | header + search bar + 6 skeleton tiles; no spinner over the whole screen |
| Deck ready | `label · source`, 20 tiles, ⟳ in the header |
| Deck failed | search bar + "Couldn't load this list" + `⟳ Try another` |
| Searching | the typed query in the field, a single thin progress line under it; the deck dims, does not vanish |
| No results | "Nothing on **{directory}** for '{q}'." + the next-best directory as a button |
| Search failed | "**{directory}** didn't answer." + `Retry` + `Switched to TMDB` shortcut |
| Offline | last deck from cache + "Showing an older list" + an offline badge; search disabled with a hint |
| Directory without support | e.g. Live TV + a query that matches no channel → "No channel named '{q}'." |

Copy rules: name the directory, never say "source"/"API", never leave a bare "Error", and never present an
empty screen where the deck could still be shown.

---

## 6. What to delete, what to keep

**Delete**

- the `TABS` chip row (Search/Saved) — replaced by the dropdown's Saved/Downloads entries;
- the `SOURCES` chip row — replaced by the dropdown's Directory section;
- the `WANTS` chip row — moved into the dropdown's Type section;
- the "empty list on open" state — replaced by the deck.

**Keep, unchanged**

- the player, `resolvingBlock`, the human-check panel (must remain the **last** child of the root view per
  `HANDOFF.md`), downloads queue, `renderRow`/season grouping, saved videos, the in-app WebView fallback.

**Add**

| File | Role |
| --- | --- |
| `src/services/decks.ts` | the deck pool: `{id,label,kind,fetch(),map(item)}`, TTLs, health filtering, `pickDeck(exclude)` |
| `src/services/tmdbMirror.ts` | `db.wecollege.net/3` client: search, trending, popular, detail, season — one `fetch`, no key |
| `src/services/movieboxApi.ts` | guest JWT (`/country-code`), `/subject/search`, `/detail`, `/subject/play`, `/subject/caption` |
| `src/services/liveApi.ts` | iptv-org + Pluto catalogue, EPG lookup, `playable(url)` probe |
| `src/services/sportsApi.ts` | `aggregate-v1`, `detail-v1` |
| `src/components/PosterCard.tsx` | the §3 card |
| `src/components/SearchBarWithDirectory.tsx` | §2 bar + sheet |
| `src/app/videos.tsx` | becomes: deck list + search results; the old chip state collapses into one `directory` + `type` pair |

**State to replace**: `tab`, `source`, `want`, and the `query`-triggered early-return logic become
`directory: DirectoryId` + `type: 'any'|'show'|'movie'` + `query`. Persist `directory` and `type` only.

---

## 7. Budgets

| Action | Target | Worst case |
| --- | --- | --- |
| First paint (deck label + skeletons) | < 300 ms | 1 s |
| Deck loaded | < 1.2 s | 3 s |
| Search results (TMDB/MovieBox) | < 1 s | 2.5 s |
| Search (Frontsideo) | 15 s | the existing 60 s budget, unchanged |
| Detail (MovieBox) | < 1 s | 2 s |
| Detail (TMDB) | < 500 ms | 1.5 s |

Keep the existing abort-on-navigate behaviour: leaving the screen cancels in-flight deck/search fetches.

---

## 8. Risks and open questions

1. **`db.wecollege.net` is a third party's mirror.** It is the default deck and search source; if it dies
   the home screen dies with it. Mitigation in the spec: it is one entry in the pool, and the pool falls back
   to MovieBox/Archive. A user-supplied TMDB key would make it replaceable in one line (`SOURCE-API-LIST.md`).
2. **MovieBox search needs the guest JWT**, which is one extra request on first use. Cache it per launch;
   on 401, refetch once (`SOURCE-CATALOGUE.md` §2).
3. **The 20-item promise is per-deck.** `everyone-search` returns 10+10 from two categories — that is the
   only deck that must merge two lists to reach 20.
4. **Live and Sports decks are not "most watched".** They are "on now". The label must say so, or the screen
   lies about what the list is.
5. **Randomness needs a test.** The only acceptance test worth writing: open the screen 5 times, see at least
   3 distinct decks, never the same deck twice in a row.
6. **No poster is common on Archive.** Do not let one card break the grid; use the placeholder path.
