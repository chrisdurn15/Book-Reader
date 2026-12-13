# Mining the frontsides for one episode (Red Dwarf S1E6, TMDB show 326)

Every streaming site fmhy.net lists was asked for the same episode — the one the app could not play —
to find out (a) which sites actually serve it and (b) what generalises, so the app can find them itself
instead of relying on a hand-kept list.

Re-run with the scripts in `fmhy-extractor/mine/` (recipe at the bottom).

## Scope: all of them, not the curated ones

fmhy marks only its curated picks in **bold**. The bold-only reading of the four streaming sections is
28 hosts; the sections themselves hold 246:

| Section | Entries | Links | Distinct hosts |
| --- | --- | --- | --- |
| `stream-aggregators` | 61 | 178 | 132 |
| `p-stream-forks` | 5 | 19 | 14 |
| `dedicated-server` | 29 | 60 | 58 |
| `multi-server` | 36 | 66 | 55 |

Mirrors are kept as separate candidates, because they are **not** interchangeable: `cinemaos.live`,
`cinemaos.tech` and `cinemaos.me` answered with a Cloudflare check while **`cinemaos.in` played the
episode**. Grouping an entry's mirrors together as "the same site" would have thrown that away.

## Answer

**Three sites serve S1E6**, and all three are episode-length, per-episode files:

| Site | Route | Stream | Evidence |
| --- | --- | --- | --- |
| `ghostflix.st` | `/play?id=326&type=tv&season=1&episode=6` | `macdn.hakunaymatata.com/resource/761a1de7….mp4` | 251,878,356 bytes, **29.5 min**, no Referer needed |
| `cinemaos.in` | `/watch/tv/326?season=1&episode=6` | `bcdnt.hakunaymatata.com/resource/761a1de7….mp4` | same 29.5 min file via another CDN host |
| `movienerds.site` | `/watch/tv/326?season=1&episode=6` | `api.movienerds.online/api/stream/proxy.m3u8?b64=…` | HLS, 222 segments, **29.5 min** (E1: 226 segs, 30.1 min) |

`ghostflix` and `cinemaos` return the same media file from the same CDN family, so they are one source
in two places. `movienerds` is independent (a third-party proxy to `planetaryodyssey.xyz`).

**And one provider, which is the better answer: `vidlink.pro`.** `https://vidlink.pro/tv/326/1/6` plays
E6 (`bcdn4.hakunaymatata.com/resource/761a1de7….mp4`, the same 29.5-minute file) with **nothing in front
of it** — no aggregator, no search. E1 returns a different file (`…/618995a4….mp4`). That is the shape
worth preferring: one page load, TMDB id in the URL.

## VylaTube (`yt.vyla.cc`): an aggregator over providers

The site that "streams pretty easily" is a meta-site, and it is worth understanding rather than scraping:

- **Its routes are hash routes**: `#/search/<query>` and `#/watch/tv/<tmdbId>/<season>/<episode>`.
  A fragment route is invisible to a URL-pattern search and to anything that reads `a[href]`.
- **Every link is `href="#"`.** The result cards are `<div class="search-title">Red Dwarf</div>`; the app's
  `READ_CARDS_JS` needs anchors, so it saw no results at all — the reason both mining passes marked this
  site "no search results" while a person finds the show in two clicks.
- **It embeds a provider, not a stream.** `#/watch/tv/326/1/1` iframes `player.cinezo.live/embed/tv/326/1/1`.
- **"66 sources" is a cycle, not a list.** The pill in the player (`#embedServerBtn`, labelled with the
  current provider) opens *Reload / Next Server / Cancel*. Pressing "Next Server" switches the iframe to
  the next provider. Cycling on S1E6 walked **Cinezo → CineSrc → FlaxMovies → nxsha → VidBolt → VidFast →
  VidLink**, and only **VidLink** produced a stream. That cycle is the cheapest way to discover new
  providers: it is one page and one button per provider.

So the useful output of this site is its provider list, not the site. `vidlink.pro` was taken from it and
now leads `PROVIDER_TEMPLATES` in the app.

Everything else — 243 of 246 hosts — does not serve this episode.

## How each site was tested

1. **By TMDB id** (all 244 hosts, 7 URL shapes each, no search): `/tv/{id}`, `/play?id={id}&type=tv&…`,
   `/watch/tv/{id}?season={s}&episode={e}`, `/series/{id}`, `/show/{id}`, `/title/tv/{id}`,
   `/tv/{id}?play=1&season={s}&episode={e}`. If the page listed episodes, the site's own E6 link was used.
2. **By title search** (the 147 hosts that do not use TMDB ids — lookmovie, primewire, yesmovies,
   watchseries and friends): type "red dwarf" into the site's own search box, else its URL patterns,
   open the card, then the episode.

Both passes then followed the player (page → embed as top document → click → retry) and recorded any
media request.

## False positives, and how to spot them

A stream appearing is not the episode. These are the traps that were actually hit:

- **Ad clips shared by many sites.** `subduepaler.cyou/lp/…mp4` (171–282 KB, 0.0–0.2 min) turned up for
  aether.st, catflix.mov, meowly, moviepire and others; `macdn.aoneroom.com/…-sd.mp4` (4 MB, 1.57 min)
  appeared identically on four unrelated sites. **A stream URL that repeats across different sites is an
  ad, not content.**
- **The same file for every episode.** Comparing E1 with E6 exposes sites that ignore the episode:
  `media.punkflix.net/s/d9d6b703…` on arrowtv.net, arrowtv.st and cinezo.st; `macdn…/618995a4….mp4` on
  atlantic.bz and cine-nest; `nebula.bright67.online/hls/baf8874c…` on shuttletv.pk.
- **`?play=1` routes that play episode 1 regardless.** arrowtv's `/tv/326?play=1&season=1&episode=6`
  streams E1, and the page's own text says *"Playing - Episode 1 - The End"*.
- **Comparing raw signed URLs is not enough.** Signatures and CDN hosts rotate, so two loads of the same
  episode differ. Compare the file's resource id, or the HLS segment list, or the duration.

Only the mp4 duration (`mvhd` box) or the summed HLS `EXTINF` settles it: an episode is ~29 minutes, an
ad is under two.

## Where the multi-server sites keep their data

They do have complete seasons and posters — in different places, which is why one reader missed them:

| Site | Episode list | Player |
| --- | --- | --- |
| `tvids.icu` | real links, whole show: `/watch5445/red-dwarf/season-01-episode-06-me2` | "Server 1 ⌄" dropdown on the episode page |
| `hydrahd.com` | real links, whole show: `/watchseries/<slug>/season/1/episode/6` | player container does not exist until it mounts (one empty iframe); page says "switch server using options below" |
| `watchseries.bar` | **none in the DOM** — it renders episodes from `api.themoviedb.org/3/tv/326?…&api_key=…` called from its own JS | same page, "Play" |
| `yt.vyla.cc` | hash routes, cards are `<div>`s | provider cycle via `#embedServerBtn` → "Next Server" |

So `seasonEpisode()` and `READ_DETAIL_JS` now understand `/season/<s>/episode/<e>` and
`season-01-episode-06-me2`, and `showIdFromUrl()` understands `/tv/<slug>/<id>` (watchseries' shape, which
carries the TMDB id a provider needs).

The pattern underneath all of them is **TMDB**: the show id, the season list, the episode names and the
posters are TMDB data, and the sites are thin skins over it. Reading TMDB directly would give a complete
episode list and a poster for every title in one place — it needs an API key decision (the sites embed a
public one in their JavaScript), so it is written down here rather than done.

## Check every server, not just the default

A player mounts with one server already chosen and keeps the rest behind a menu, so **a dead first
server is indistinguishable from a site with nothing**. Every verdict above that was reached by looking
at the default server was therefore provisional, and at least one was wrong:

- `tvids.icu` was written off as "no episodes". It lists the **whole show** as real links
  (`/watch5445/red-dwarf/season-01-episode-06-me2`) and offers **14 server options**; clicking
  *Server 1 ( Pass )* produced `https://vip.1x2.space/playlist/…`. It is now the one seeded site measured
  with both complete seasons and playback.
- `yt.vyla.cc` only played on the seventh provider (VidLink) — the same lesson.
- `hydrahd.com` mounts `1src.org` as server 1 and shows a *Select a Server* control, but did not stream
  in any run, and its option list stayed collapsed in the probe. Unresolved, not disproved.

The resolver now does this for every site: `OPEN_SERVERS_JS` opens the collapsed menu,
`READ_SERVERS_JS` reads whichever alternatives the page offers (select options, labelled controls),
`pickServerExpression()` chooses one, and `captureStream()` tries **every** option in order within a 30s
sweep, returning the moment one serves.

`watchseries.bar`'s player offers **VidFast, VidNest, CineSrc, VixSrc** (its default, VidNest, streamed
through `ss-cf.ehgfdas.workers.dev`). **VixSrc is the one that works for the user**, and its route is
real: `https://vixsrc.to/tv/326/1/6` renders `vixsrc.to/embed/707542?token=…&t=UmVkIER3YXJm` while
`/tv/326/1/1` renders `…/embed/753532` — per-episode ids, and the `t` token is the show name in base64.
**But that embed answers `403 Forbidden` when opened on its own**: it requires the referer of its parent
page, and a nested cross-origin iframe cannot report its requests to the React Native WebView (the
message bridge is main-frame only). So VixSrc works for a person and not for the resolver as it stands;
reaching it needs the embed loaded with a `Referer` header (`WebView source={{ uri, headers }}`), which
the hidden browser does not currently do.

## Decoding the five broadest sources (and what it taught)

fmhy prints a source count next to each entry, so the broadest five were probed for *how you give up a
title* — the thing that decides whether a site is usable at all:

| Site | Declared | Search box | Results readable? | Verdict |
| --- | --- | --- | --- | --- |
| `yt.vyla.cc` (VylaTube) | 66 | yes | **no anchors** — but tiles click | clicking a tile opens `#/watch/tv/326/1/1`, so the id is recoverable |
| `download.duafile.com` (DuaFile) | 57 | yes | opens `browse?q=…` | a download browser, not a player |
| `ev01.ws` (Ev01) | 54 | yes | **nothing** — no anchors, no tiles | unreadable |
| `watchorbit.me` (WatchOrbit) | 51 | yes | anchors, but trending won | search unreliable |
| `aloso.vercel.app` (Aloso) | 46 | **no** | 10 anchors, none matching | unusable |

Two lessons, both now in the code:

1. **Breadth is not searchability.** The sites with the most sources were the least searchable, so the
   ordering is evidence first (`listed` count — how often a site has answered a search) and declared
   breadth second. Ranking by breadth alone put the five above in the first slots and returned nothing.
2. **A substring match is not a match.** The probe accepted `watchorbit.me/movie/the-shawshank-redemption-278`
   as a hit for "red dwarf", because "red" is inside "redemption". `titleMatches()` now matches whole
   words, so a film whose slug merely contains a query word is not returned as a result.

VylaTube remains the one broad source worth a click-based reader: its tiles are divs with no `href`, but
clicking one navigates to a hash route that carries the TMDB id, which is exactly what the provider pass
needs. That is the next piece of decoding rather than another ranking tweak.

## Decoding the next five (positions 6–10)

Continuing down the declared-source list:

| Site | Declared | Search box | What it gives back |
| --- | --- | --- | --- |
| `pawflix.foo.ng` (Pawflix) | 41 | **no** | nothing; earlier runs got a 502 |
| `milkbox.fyi` (MilkBox) | 40 | yes | 3 anchors, 2 tiles, no match |
| `flixfusion.cyou` (FlixFusion) | 40 | yes | **nothing** — no anchors, no tiles |
| `zetmoon.live` (ZetMoon) | 39 | **no** | nothing |
| **`comvie.lol` (Comvie)** | 39 | yes | **works**: opens `/title/tv/326` with episode links |

Comvie is the useful one, and it is a **second decodable family**:

- show page `/title/tv/{tmdbId}` — the id is in the path, so `showIdFromUrl()` reads it;
- episodes `/watch/tv/{id}?s=<season>&e=<episode>` — the `?s=&e=` shape, which `seasonEpisode()` already
  understood;
- seasons behind a dropdown (`div.season-head` "Episodes & Seasons", a `dd-btn`), so it shows one season
  at a time exactly like arrowtv did;
- its `og:image` is its own logo, so the poster needs the image heuristic rather than the meta tag.

Two additions came out of it: `/title/tv/{id}` is now one of the id routes the retry probes (third after
`/tv/{id}`), and the poster fallback finally uses "the one big image that is taller than it is wide", because
clones like this serve their own artwork with nothing in the markup to identify it.

Of ten broad sources, exactly **two** give a usable page: VylaTube (by clicking a tile) and Comvie (by id).
The rest have no search box, render nothing readable, or answer with a download index.

## The whole multi-server list, swept

Every remaining site in the section was put through the same decode (does it search, does it give a page,
does that page carry an id or episodes). Of 31 more:

| Workable | What it gives |
| --- | --- |
| **`youshows.org`** (9) | `/watch/tv/326` — id in the path, and a real TMDB poster |
| **`watch.cinewave.qzz.io`** (22) | `/details/tv/326` — a third id-route shape |
| **`primeshows.org`** (9) | `/tv/225119-red-dwarf` — the id *before* the slug |
| **`heartivewatch.pages.dev`** (12) | hash search (`#/search?q=…`), like VylaTube |
| not workable | hdtoday, cineshine, moviepire, phland, cine-nest, youflex, flixvo.pro/.fun, fishystream, flyflix, cinebytv, candlestream, streamex.hn/.ws, meowly, bingeflix, netshows, 1waves, 1flow, 1tube, fireflix4, aurorascreen.mov/.org, tonkacine, moviestowatch, anicine, watch-tvseries — no search box, nothing rendered, or a hit that was a different title |

Total across the section: **six sources are genuinely decodable** — hydrahd (13), comvie (39), tvids (9),
watchseries.bar, youshows (9), plus cinewave/primeshows for id lookups — out of 55 domains. That ratio is
the honest measure of this list, and it is why the app now ranks by evidence rather than declared breadth.

The sweep also caught the last matching bug: `Red Shoes and the Seven Dwarfs` and
`The Shawshank Redemption` were being accepted for "red dwarf" because *one* query word matched.
`titleMatches()` now requires **every** significant word, in whole-word form.

## The patterns worth automating

1. **Providers beat aggregators.** The aggregators in the fmhy list embed one of a handful of players,
   and those players address an episode by TMDB id alone (`vidlink.pro/tv/{id}/{s}/{e}`,
   `ghostflix.st/play?id={id}&…`, `cinemaos.in/watch/tv/{id}?season=…`). Hitting a provider directly is
   one page load; hitting an aggregator is a search, a detail page, an episode list and *then* the same
   player. The app now tries `PROVIDER_TEMPLATES` first, before any site is opened.
2. **The same show has the same TMDB id everywhere.** `ghostflix.st/play?id=326`, `cinemaos.in/tv/326`,
   `movienerds.site/tv/326`, `cinezo.st/tv/326`, `flystream.net/tv/326`, `7movies.mn/tv/326`,
   `atlantic.bz/title/tv/326`. The id is already in the URL that failed, so a retry never has to search.
2. **Each site states the episode in its own route**, and that route is stable:
   | Shape | Sites |
   | --- | --- |
   | `/play?id={id}&type=tv&season={s}&episode={e}` | ghostflix.st |
   | `/watch/tv/{id}?season={s}&episode={e}` | arrowtv.net, cinemaos.in, movienerds.site, wolftv.st |
   | `/tv/{id}?play=1&season={s}&episode={e}` | flystream.net, cineruv.website |
   | `/watch/play/tv/{id}?season={s}&episode={e}` | wolftv.st |
   | `/watch/show/{id}-<slug>/{s}/{e}` | cno.to |
   A page that played is therefore a template (`episodeTemplate()`), and the next episode or show is
   one page load with no search, no detail page and no episode list.
3. **Shared players mean shared failure.** `macdn.hakunaymatata.com` serves ghostflix, cinemaos and
   atlantic; `player.cinezo.live` serves arrowtv and cinezo.st; `subduepaler.cyou` is the ad network
   used across a dozen ad-wrapper sites. Skipping a site whose player just failed avoids repeating it.
4. **Search is the blind spot, not playback.** `flixer.gd` reported *"28 results found"* and
   `shuttletv.pk` *"15 results"* for "red dwarf", but neither has a single `<a href>` containing it —
   the cards are `<div>`s with `img alt` and click handlers, so `READ_CARDS_JS` sees nothing. Those
   sites are still reachable *by id* on a retry, which is another reason to prefer the id route.
5. **Cloudflare is common and passable** (popcornmovies, spacedom, cinemaos.live/.tech/.me, nepu.*,
   supernova, riddomovie, hollymoviehd, flixvo.pro, tvids.me) — the app's human-check panel handles it,
   so a site that 403s a plain fetch may still play.

## What changed in the app because of this

- **Discovery reads every link in the streaming sections, mirrors included** (`parseFmhySources`), not
  just the bold ones: 28 hosts → ~246. Mirrors are kept because a mirror can be the one that works.
- `MAX_DISCOVERED` 8 → 200, `PROBE_LIMIT` 12 → 24, liveness probing batched (10 at a time) with a 12s
  budget. The old cap of 8 is what hid `ghostflix.st`, which sits about twelfth in fmhy's own order.
- `fmhy-site-records.json` remembers, per site, the route that played (a template) and ok/bad counts.
  `resolveFmhyStream()` learns the template of any page that plays; the retry's first pass tries learned
  templates directly (one page load), and `orderForRetry()` puts sites that have played first and ones
  that just failed last.
- `ghostflix.st`, `cinemaos.in` and `movienerds.site` are seeded both as bundled sites and as templates
  (`SEED_TEMPLATES`), so a cold start has a route that measurably works. A learned record replaces a
  seed as soon as the site shows its own shape.
- `isTrailerUrl()` also catches frontside-hosted trailers (`/api/imdb-trailer-media/x.mp4`,
  `imdb-video.media-imdb.com`), which are ordinary media files and were otherwise indistinguishable.

## Re-running the mining

```powershell
# 1) the app's real page scripts
node --experimental-strip-types fmhy-extractor/mine/dump_scripts.mjs
# 2) every link in the streaming sections (writes fmhy_sites.json + fmhy_hosts.txt)
python fmhy-extractor/mine/list_sites.py
# 3a) by TMDB id, no search — the pass that found the working sites
cd fmhy-extractor/mine
python scan_by_id.py --show-id 326 --season 1 --episode 6 --from-fmhy
# 3b) by title search, for the sites that use slugs instead of TMDB ids
python mine_sites.py --from-fmhy --query "red dwarf" --show-id 326 --season 1 --episode 6
```

`--sites a.example b.example` checks a shortlist. Extend `SHAPES` in `scan_by_id.py` when a site's
URL vocabulary changes; that list is the whole of the id-based method.

When a site plays, confirm the episode before believing it: fetch its stream for E1 and for the episode
in question and compare resource ids or segment lists, and read the duration out of the mp4's `mvhd` box
(or sum the HLS `EXTINF`s). Episodes are ~29 minutes; ads are seconds.
