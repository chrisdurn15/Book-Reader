# Handoff

Two features live in this app and they are deliberately separate: a **book reader** (the home screen) and
**Movies & TV** (a screen of its own, reached from the home, sharing nothing with the reader but the app
shell). Read the section for whichever you are touching.

---

## Books: LibGen is the only shadow source, and it works

**Anna's Archive is gone** — do not re-add it. Its 8 services, the unreachable `/book-search` stack (8 more
files) and `plans/annas-archive-plan.md` were deleted on 2026-12-13; `grep -ri anna src/` must stay empty.

**One implementation of LibGen lives in `src/services/libgen.ts`** (search, 9-column table parsing, mirror
health, and the download chain). `src/app/index.tsx` only maps a row to a `SearchResult`.

- Working mirrors, measured: **`libgen.la`, `libgen.vg`**. `libgen.is/.rs/.st` are one dead host;
  `.li/.bz` refuse; `.gs/.pm` no longer resolve. The list is a seed — `libgenMirrorList()` reorders it by
  health (10 min after a network failure, 24 h after a 404 on search).
- **`/get.php?md5=` is an HTML landing page, not a file.** The chain is
  `/get.php?md5=` → the relative `get.php?md5=…&key=…` anchor → `206` → redirect to `cdnN.booksdl.lc`.
  `ALLOWED_HOSTS` must keep `booksdl.lc` or the download is refused as an unexpected address.
- Live check: `searchLibgenRows()` returns 26 rows with author/year/size/format, and a resolved download
  answers `206` with `PK\x03\x04` (EPUB).

The books home is **books only**: wordmark, then Open a file · Library · Find books · Movies & TV. There is
no recents list and no video content of any kind on it — keep it that way.

---

## Movies & TV: how it works now

**Frontsideo is deleted, and it is a dead end — do not rebuild it.** The whole site-scraping layer is gone:
`fmhyWebView.tsx` (the hidden browser, the capture pipeline, the server sweep), `fmhySources.ts`,
`fmhyScrapeScripts.ts`, `fmhy.ts`, and `fmhy-extractor/` with its Python miner. Roughly 200 KB of code was
replaced by 4 KB of `playback.ts`. The reason is measured, not aesthetic: every "streaming site" is a skin
over one catalogue, so searching the sites added a search box and nothing else. `SOURCE-TRACE.md` is the
proof of that, and of the two resolvers that replace them.

### The four directories (one search bar, dropdown at its end)

| Directory | Key | What it does |
| --- | --- | --- |
| **TMDB** (default) | `tmdb` | Keyless TMDB mirror: search, cards, posters, descriptions, **every episode** |
| Live channels | `live` | iptv-org's 18,933-stream list, filtered client-side |
| Internet Archive | `archive` | advancedsearch, curated collections first then the whole of `mediatype:movies` |
| Wikimedia Commons | `commons` | the flat file list |

**TMDB is `db.wecollege.net/3`** — a TMDB-compatible mirror with no key and no login (`SOURCE-API-LIST.md`).
`src/services/videoSearch/tmdb.ts` wraps it and falls back to a borrowed API key if the mirror ever stops
answering. It is a third-party mirror: unpromised, and a key of our own swaps in one constant.

### The home screen: six shelves

`src/services/decks.ts`. Popular shows, popular films, then four genre shelves (comedy, sci-fi & fantasy,
crime & thriller, animation) — twenty posters each, each with its own ⟳ that cycles or refetches *that*
shelf only. Two traps that cost a run each:

- TMDB's discover endpoint is **`/discover/tv`**, not `/tv/discover`. Wrong order returns nothing, silently.
- Genre id spaces differ between shows and films: sci-fi is `10765` on television and `878` in film, so a
  genre shelf states the kind it browses.

### Playback

`src/services/videoSearch/playback.ts` → `sources.ts` (the registry) → `resolvers.ts` (the protocols).

An episode URL carries its own TMDB id and episode number (`vidlink.pro/tv/<id>/<s>/<e>`), so resolution is
two or three plain fetches and **no browser**:

```
VixSrc  /api/tv/<id>/<s>/<e> → embed → window.streams → playlist + token   (HLS, films and TV)
VidLink /api/b/tv/<token>/<s>/<e>?multiLang=1 → qualities{url,size,duration} (MP4, TV)
```

- **Every 4xx is definitive, 429 included** — that exception was tried and live testing disproved it.
  `sources-policy.ts` holds the quarantine rules; 18 assertions cover them.
- A provider that answers while its CDN refuses the player is `ok-no-bytes`: a network refusal, never a dead
  provider.
- **`contentType: 'hls'` must be set for playlist URLs.** The vixsrc playlists have no `.m3u8` extension;
  without it the platform exposes no audio or subtitle track lists at all.
- **English audio** is selected from `player.availableAudioTracks` once per stream; if tracks exist and none
  is English, a pop-up says which language it does offer. No tracks declared → say nothing.

### Downloads

`archiveVideo.ts` downloads direct files. A catalogue episode has no file until a provider answers, so its
Download button resolves first — asking for **`preferFile`**, because the best playback answer is often an
HLS playlist and a playlist is not a file. When nobody offers one, the person is told instead of being handed
a `.m3u8`. Downloads carry headers, because some CDNs require a referer.

### Appearance

`src/constants/videoTheme.ts` — **Nocturne** (dark) and **Matinee** (light) with four surface levels, one
amber accent, a real `hairline` token and computed contrast. `videos.tsx` reads `vt.*` everywhere and
`theme.*` nowhere: the Videos area must not inherit the reader's beige, because a paper colour mutes a poster.
`THEME-SPEC.md` has the reasoning; P0 is built, the gradients/glass/wash phases are not.

### Navigation

A `⌂` button in the **top-left of every page**, and it always means Home, never back. Inside a video item
that corner becomes `‹ Results`. A bottom tab bar existed briefly and was removed; the home's `Movies & TV`
button is the way in from books.

---

## Specs in this repo, and their status

| Doc | Status |
| --- | --- |
| `THEME-SPEC.md` | **P0 built** (tokens + migration). P1 gradients, P2 glass, P3 wash/grain open |
| `PLAYER-UI-SPEC.md` | **P0 built** (episode cards with stills, dates, overviews). Custom controls, thumbnails, cinema mode open |
| `VIDEOS-HOME-SPEC.md` | Deck pool and the dropdown are built; the `PosterCard` component is inline instead |
| `SOURCE-TRACE.md` | Proof that the sites are one catalogue, and the two browserless resolvers. **Implemented** |
| `SOURCE-CATALOGUE.md` | MovieBox/Vix protocol notes. MovieBox went with frontsideo; Vix is live through vixsrc |
| `SOURCE-ROTATION.md` | The registry and its quarantine rules. **Implemented** in `sources-policy.ts` |
| `SOURCE-API-LIST.md` | Where the keyless TMDB mirror came from. **Implemented** in `tmdb.ts` |
| `SOURCE-LIVE.md` | Live TV. **Implemented** in `live.ts` |
| `BOOKS-AUDIT.md` | Book-reader survey **and its fix**: LibGen mirrors/parsing/download chain corrected, Anna's Archive and the dead `/book-search` stack deleted (commit `4b2ecaf`) |
| `TITLE-CARDS.md` | Per-service top-show cards, metadata only: JustWatch `popularTitles` + the TMDB mirror's `discover` by provider/genre/region. **Not implemented** |
| `CARD-TO-PLAYBACK.md` | How a card becomes a stream: TMDB cards already carry the id (10/10 resolved), JustWatch cards need one title+year lookup (3/3), shows→vidlink and films→vixsrc, and a shelf must never resolve eagerly (a burst earns 429). **Not implemented** |
| `TITLE-CARDS-SERVICES.md` | The finished service list: codes come from JustWatch's own `packages(country)` catalogue (353 US, 162 GB, 80 AU…), with 42 services verified by querying them, the regional set, the TMDB fallback for Freevee/Crackle, and corrections to the tier codes (`ppp`/`ppe`, `pct` vs `pcp`). **Not implemented** |
| `WATCH-PARTY.md` | Two people on different networks, same video, no server of ours: anonymous MQTT over `wss://` proven round-trip (emqx/hivemq), the leader/follower protocol with clock offset and rate-nudge drift correction, the deep-link loose-sync fallback, and SharePlay as the last phase (iOS-only, native module, shares the session and never the FaceTime media). **Not implemented** |
| `WATCH-PARTY-INVITES.md` | The party as a foundation: no SharePlay, `resolveStream(pageUrl)` as the shared intent, and the four invite mechanisms (room code + share sheet, deep link with the timestamp, a spoken passphrase that derives the topic, QR), plus multi-party rules and the sealed-payload option. **Not implemented** |

## What only a device can verify

- Whether the phone's address is served by the VixSrc CDN (it 403s from the dev machine after a mining run).
- Whether VidLink's `bcdn*` edges serve the phone — they answer 426/429 to everything tried so far.
- The audio track list a given provider exposes, and therefore whether the English selection has anything to
  choose from.

## Testing recipe

```bash
npx tsc --noEmit                                 # must be 0 errors
npx expo lint                                    # one long-standing VideoPrefs {} warning is expected
node --experimental-strip-types <scratch>.mjs    # resolvers/decks/policy are importable outside RN
```

The pure modules (`resolvers.ts`, `sources-policy.ts`, `tmdb.ts`) import nothing from Expo, so they can be
exercised with plain `node`. `decks.ts` used to be among them; it now reaches the provider list through
`videoSearch/services.ts`, so it needs the app — probe the same endpoints by hand instead. `sources.ts`,
`playback.ts` and `archiveVideo.ts` use extensionless imports for Metro and cannot be loaded by node directly.

## Gaps worth knowing

- The **embed player is extracted, not deleted**: `src/components/EmbedPlayer.tsx` (231 lines) owns the
  probe protocol, the captcha await-and-resume loop and the source cycling. It is dormant — the resolvers
  answer with stream URLs, so nothing sets a page URL — and kept deliberately, because the probe and the
  verification loop are the expensive things to rebuild. `videos.tsx` renders it in one place and keys it by
  page and source index, so a new source starts a fresh watchdog budget instead of inheriting a spent one.
- `findTmdbId()` in `tmdb.ts` is exported and currently unused; it is the bridge for anything that arrives
  without an id.
- `bookshelf-screen.tsx`, `hint-row.tsx` and `services/bookshelf/` are imported nowhere — in-progress book
  work, left alone deliberately.
