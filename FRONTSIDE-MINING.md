# Mining the frontsides for one episode (Red Dwarf S1E6, TMDB show 326)

Written after asking every curated fmhy frontside for the same episode — the one the app could not
play — to find out (a) whether any site has it and (b) what generalizes, so the app can find it
itself next time instead of relying on a hand-kept list.

Re-run with the scripts in `fmhy-extractor/mine/` (see the bottom of this file).

## Answer

**One site plays it: `ghostflix.st`** — and it needed no search at all:

```
https://ghostflix.st/play?id=326&type=tv&season=1&episode=6
  -> https://macdn.hakunaymatata.com/resource/761a1de7….mp4   (251,878,356 bytes, 29.5 min)
```

Verified as the real episode rather than a trailer by reading the mp4's own duration, and by checking
that each of E2–E6 is a *different* file of the same length class (28.6–29.9 min):

```
E2 261127077 bytes 28.9 min    E3 272122108 bytes 29.9 min    E4 257032211 bytes 28.6 min
E5 238233690 bytes 29.7 min    E6 251878356 bytes 29.5 min
```

The file needs **no Referer** (HTTP 200 with and without `Referer: https://ghostflix.st/`), which is
unlike the cinezo/punkflix CDN the app already handles.

## What the 43 curated sites did

`PLAYED` here only means *a stream appeared*; see "False wins" below for what survived checking.

| Site | Mine result | Note |
| --- | --- | --- |
| ghostflix.st | PLAYED in page | **confirmed S1E6** — macdn mp4, 29.5 min |
| arrowtv.net | PLAYED after click | false win: the same punkflix hash as S1E1 |
| atlantic.bz | PLAYED after click | same file for E1 and E6; E6 page yields nothing |
| cno.to | PLAYED in page | then Cloudflare ("Just a moment…") on every later load |
| pressplayz.top | PLAYED in embed | played **Futurama** S1E1, not Red Dwarf |
| anicine.live, arc018.stream, bikiniflix.xyz, chillflix.lol, cinejoy.pk, flystream.net, lemovie.site, meowtv.ru, primeshows.org, sleepy.lat | silent | page reached, no stream ever requested |
| bingebang.sx, catflix.mov | detail is not the show | search result opened an unrelated page |
| dulo.mov, zetmoon.live, fireflix4.pages.dev, rivestream.app | dead | browser error, `/dead`, or DNS failure |
| ee3.me | login wall | `/login?redirectTo=` |
| noxx.gg | verification page | `/verify` |
| popcornmovies.st, spacedom.live | Cloudflare | "Performing security verification" |
| vumeto.live | dead | "Product activation error" |
| 7movies.mn, sweetfox.st, flixer.gd, shuttletv.pk, moanatv.lfmx.app, movy.sx, basement.rest, cinelite.st, aether.st, bstsrs.in, nepu.io, primewire.mov, way2movies.vip, vivarium.st | no search results | see "Search is the blind spot" |
| nexa.mov, reelix.ac | timeout | over 75s to reach anything |

## The patterns worth automating

1. **The same show has the same TMDB id on every site.** All of these were reached with `326`:
   `ghostflix.st/play?id=326`, `cinezo.st/tv/326`, `flystream.net/tv/326`, `7movies.mn/tv/326`,
   `atlantic.bz/title/tv/326`. So a retry never has to search: the id is in the URL that failed.
   This is what `showIdFromUrl()` / `showUrlsForId()` already exploit.

2. **Each site states the episode in its own route, and the route is stable.** Observed shapes:
   | Site | Episode route |
   | --- | --- |
   | ghostflix.st | `/play?id={id}&type=tv&season={s}&episode={e}` |
   | arrowtv.net, cinezo.st | `/watch/tv/{id}?season={s}&episode={e}` |
   | flystream.net | `/tv/{id}?play=1&season={s}&episode={e}` |
   | cno.to | `/watch/show/{id}-<slug>/{s}/{e}` |
   | cinelite.st / catflix-style clones | `/media/tmdb-tv-{id}-<slug>` |
   Once a site has played, its page URL can be turned into a template (`episodeTemplate()`), and every
   later episode or show needs one page load — no search, no detail page, no episode list. This is
   now learned automatically and stored per site.

3. **The same player shows up behind unrelated sites.** `macdn.hakunaymatata.com` served both
   `ghostflix.st` and `atlantic.bz`; `player.cinezo.live` serves `arrowtv.net` and `cinezo.st`; and
   when it is broken, both are broken at once. A site sharing the failed site's player is therefore
   not worth opening (`triedPlayers` does exactly this).

4. **Search is the blind spot, not playback.** `flixer.gd` said *"Search Results for: "red dwarf",
   28 results found"* and `shuttletv.pk` *"15 results, Red Dwarf 1988"* — but neither has a single
   `<a href>` containing "red"/"dwarf": the cards are `<div>`s with image `alt` text and click
   handlers. `READ_CARDS_JS` only reads anchors, so the app sees nothing. Any site like this can
   still be reached *by id* on a retry, which is another reason to prefer the template route.

5. **Cloudflare is common but passable** (popcornmovies, spacedom, cno.to, noxx.gg) — the app's
   human-check panel is the mechanism; a site that answers 403 to a plain fetch may still play.

6. **A "win" can be the wrong episode.** Three of the five streams found were not E6: arrowtv's click
   replayed E1, atlantic ignored the episode params, and pressplayz served another show entirely. Any
   claim that a site works for a *specific* episode has to compare that episode's stream with a
   neighbouring one.

## What changed in the app because of this

- `MAX_DISCOVERED` raised 8 → 40. The old cap took the first 8 of the ~40 curated sites, which is
  exactly why `ghostflix.st` was never seen: it sits ~12th in fmhy's own order.
- New `fmhy-site-records.json` knowledge file: a template per site that has played, plus ok/bad
  counters. Written by `noteSiteOutcome()`, read by `getSiteKnowledge()`.
- `resolveFmhyStream()` learns the template of any page that plays; the retry's **first pass** tries
  those templates directly, one page load each.
- `orderForRetry()` puts sites that have played first, never-tried next, and sites that just failed
  last — so a failure elsewhere does not make the app repeat itself.
- `ghostflix.st` is seeded (bundled list + `SEED_TEMPLATES`) as a cold start, because it is the one
  measured to play this episode. The learned record replaces the seed as soon as it differs.
- `isTrailerUrl()` now also catches frontside-hosted trailers (`/api/imdb-trailer-media/x.mp4`,
  `imdb-video.media-imdb.com`), which are ordinary media files and were otherwise indistinguishable
  from the episode.

## Re-running the mining

```powershell
# 1) the app's real page scripts
node --experimental-strip-types fmhy-extractor/mine/dump_scripts.mjs
# 2) the site list (also writes fmhy_hosts.txt)
python fmhy-extractor/mine/list_sites.py
# 3) ask them all for one episode; append-only results.jsonl
cd fmhy-extractor/mine
python mine_sites.py --from-fmhy --query "red dwarf" --show-id 326 --season 1 --episode 6
```

`--sites a.example b.example` checks a shortlist instead. Playwright + Chromium are needed, and run it
from a directory that is **not** `%TEMP%` (an `inspect.py` there breaks Playwright).

When a site plays, confirm it is the right episode before believing it: fetch the stream's URL for
E1 and for the episode in question and compare, and for an mp4 read the duration out of the `mvhd` box
— an episode is ~29 minutes, a trailer is 1–3.
