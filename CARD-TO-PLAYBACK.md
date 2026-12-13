# From a poster card to a playing video

> **Status: the free join is implemented; the JustWatch join is not.** Every shelf card is a TMDB discover
> card, so it already carries the TMDB id the resolvers take — tapping a card opens the episode list with
> **zero** resolve calls, which is §6's rule ("the resolver is a tap action, never a shelf action") held by
> construction rather than by discipline.
>
> §5's honesty rule is in the UI: a shelf may say *Popular on Netflix* — that is a claim about ranking data
> and it is true — while the action says **Play**, never "Watch on Netflix". The providers we actually have
> are named on the item screen.
>
> Not needed yet: the JustWatch title+year join (§3), which only becomes necessary if a non-TMDB card source
> is added. §6's 429 backoff and the cached fact-not-URL rule are already in `sources-policy.ts`.

Answer: **yes, and it is two joins, both verified end to end.** One is free (the card already carries the
key), one costs a lookup (the card carries someone else's id). Nothing implemented — this is the wiring.

Measured 2026-12-13, plain HTTP, no browser. Probes: `C:\Users\Chris\pb\card_to_stream.py`,
`card_retry.py` (plus `vidlink_crypto.py` for the token).

---

## 1. The id lattice — why one join is free and the other is not

| Card source | What it carries | Can it play directly? |
| --- | --- | --- |
| **TMDB discover** (per service / genre / region) | **`id` = the TMDB id** the resolvers take | **yes — no lookup** |
| **JustWatch** `popularTitles` | `id` = a JustWatch node id (`ts287292`), `fullPath` (`/us/tv-show/from`), title, year, poster | **no** — needs title+year → TMDB id |
| **MovieBox** rails | `subjectId` (snowflake), cover, description | yes, but its own play route (guest = 360p) |

The resolvers are keyed by **TMDB id**: `vidlink.pro/api/b/tv/<token>/<s>/<e>` and `vixsrc.to/api/tv/<id>/<s>/<e>`.
So any card that carries a TMDB id is one request from a stream, and any card that does not needs exactly one
search call to get one.

---

## 2. Verified: the free join (TMDB discover → stream)

Five services, two shows each, `season 1 / episode 1`, all through vidlink:

| Service | Show | TMDB id | Result |
| --- | --- | --- | --- |
| Netflix | NCIS | 4614 | 480p stream |
| Netflix | Stranger Things | 66732 | **2160p** stream |
| Disney+ | NCIS | 4614 | 480p stream |
| Disney+ | The Simpsons | 456 | 360p stream |
| Apple TV+ | Silo | 125988 | 1080p stream |
| Apple TV+ | Slow Horses | 95480 | **2160p** stream |
| Hulu | Law & Order: SVU | 2734 | 480p stream |
| Hulu | The Simpsons | 456 | 360p stream |
| Max | Sesame Street | 502 | 1080p stream |
| Max | Game of Thrones | 1399 | **2160p** stream |

**10 of 10 resolved.** Note NCIS and The Simpsons appearing twice: the same title is genuinely available on
two services, and it resolves identically. That is a shelf-design fact (§5), not a bug.

## 3. Verified: the lookup join (JustWatch → TMDB → stream)

JustWatch's Netflix top list, matched by `title` + `originalReleaseYear`, then resolved:

| JustWatch title | Year | TMDB match | Stream |
| --- | --- | --- | --- |
| FROM | 2022 | `124364` ✔ | 2160p |
| Yellowjackets | 2021 | `117488` ✔ | 2160p |
| Black Doves | 2024 | `225385` ✔ | 1080p |

**3 of 3 matched and 3 of 3 played.** The first attempt returned `api 429` for all three — see §6: that was
vidlink throttling a burst, not a failed join; the same calls succeeded after a 75 s pause.

## 4. Films: the other resolver, and its edge

`/discover/movie` (Netflix shelf) → vixsrc `/api/movie/<id>`:

| Film | TMDB id | vixsrc |
| --- | --- | --- |
| Bad Day | 1515392 | embed id ✔ |
| Proxies | 1623160 | embed id ✔ |
| Scene | 1402181 | **404** (2026 release) |

So the shelf rule is by **kind**, not by service: shows → vidlink, films → vixsrc, and a brand-new film can
miss both. (`SOURCE-TRACE.md` has the coverage table: vidlink 8/13, vixsrc 11/13, union 13/13.)

---

## 5. The thing to be honest about: the badge is not the source

A card that says *Popular on Netflix* and a stream that comes from MovieBox are two different facts. Our
resolvers do not stream from Netflix; they stream the **same title** from the catalogue we can reach, and
the service name is a badge on the card.

Consequences worth writing into the UI:

- Shelf headers may say **"Trending on Netflix"**, **"Popular on Apple TV+"** — that is a statement about
  the ranking data, and it is true.
- The action may **not** say "Watch on Netflix". It says **Play**, and if the person taps through to the
  detail screen, the providers we actually have are listed there (VidLink / VixSrc / the exact host).
- When a title is on two services, the same TMDB id appears in both shelves. Dedupe **within** a shelf, not
  across shelves — the duplication is the information.
- When we cannot play it, say so plainly (*"In our catalogue? No — but it is on Netflix."* with the TMDB
  watch link), rather than showing a Play button that fails.

---

## 6. The rate limit is real, and it changes the design

A burst of ~13 resolve calls in a row earned `429` from `vidlink.pro`. The resolver is a *tap* action, never a
shelf action:

- **Resolve on tap only.** A 20-card shelf must never resolve 20 streams: it would 429 itself and take
  seconds per card.
- **Prefetch one**: after playback starts, resolve the *next episode* of the same show (one call, and it is
  the call the person is most likely to need).
- **Cache the answer briefly** — the URL is signed and expires, so cache the *fact* (`has stream`,
  duration) for minutes, not the URL for hours. The join (`title+year → TMDB id`) is permanent: cache it in
  the same store the app already uses for learned records.
- **Back off on 429**: a 30–60 s cooldown for that resolver, exactly as the site records in
  `HANDOFF.md` (`stream refused; reading it again once`).

---

## 7. What the wiring looks like

```
shelf (TMDB discover, per service/genre/region)
  └─ card { tmdbId, title, year, poster, score, service }
       └─ tap → Detail
            ├─ /3/tv/<id>?append_to_response=external_ids      (title, overview, poster, seasons)
            ├─ /3/tv/<id>/season/<n>                           (episodes: stills, air dates, runtime)
            └─ episode tap → resolve
                 ├─ shows:  vidlink  → vixsrc → (last) moviebox 360p
                 └─ films:  vixsrc   → vidlink
                     └─ expo-video, headers only when the CDN asks
```

JustWatch cards enter the same funnel one step earlier, through a cached join:

```
JustWatch card { jwId, title, year, poster }
  └─ join: /3/search/tv?query=<title>&first_air_date_year=<year>   → tmdbId (cache forever)
       └─ then identical to the above
```

The join is the only new code the JustWatch path needs, and it belongs next to the resolver registry rather
than in a screen.

### Acceptance criteria

1. Tap a card from any shelf → an episode list with stills and dates appears, using only TMDB calls.
2. Tap an episode → a video plays, or the failure names the resolver that refused (not a spinner).
3. 20 cards visible → **zero** resolve calls made (check the network log).
4. A JustWatch-sourced shelf behaves identically after the first card's join is computed (and the second
   visit costs no join).
5. "Same title on two services" shows twice in two shelves, and plays the same file both times.

---

## 8. Gaps

1. **New films miss both resolvers** (verified: a 2026 title 404s on vixsrc). A "new on Netflix" film shelf
   will have a higher failure rate than a show shelf — expect it and label it.
2. **The join can pick the wrong remake** (`FROM` vs a 2026 film of the same name). Match on year first,
   then title; refuse the card (fall through to a TMDB search) rather than guess when two hits share a year.
3. **Region matters twice**: the shelf's `watch_region` decides which titles appear, and the resolver's
   catalogue decides whether they play. Neither implies the other.
4. **JustWatch carries no TMDB id**, and its node id is not useful outside its own API — the join is title
   based and is therefore the one place where a wrong match is possible.
5. **`duration` is missing on most qualities** (it was `None` for every 2160p row above), so the
   "is this the episode or an ad" check cannot rely on it for every source — see the still/segment rules in
   `SOURCE-TRACE.md`.
