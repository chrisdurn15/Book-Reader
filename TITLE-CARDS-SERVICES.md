# Per-service title cards, finished: every code, proven

The first pass (`TITLE-CARDS.md`) covered nine services and got some labels wrong because the codes were
guessed. This one starts from **JustWatch's own package catalogue** and then queries every code it finds, so
nothing here is memory. Measured 2026-12-13, plain HTTP, US unless stated.

---

## 1. Do not hardcode the codes — ask for them

JustWatch publishes the list:

```graphql
{ packages(country: US, platform: WEB) { packageId clearName shortName technicalName } }
```

Returned 353 packages for the US, and the same query gives every other region:

| Region | Packages | Region | Packages |
| --- | --- | --- | --- |
| **US** | **353** | FR | 142 |
| DE | 165 | BR | 108 |
| GB | 162 | JP | 106 |
| CA | 158 | IN | 93 |
| AU | 80 | | |

Each row is `{packageId, clearName, shortName, technicalName}` — e.g.
`{337, "Disney Plus", "dnp", "disneyplus"}`. **This is the maintenance answer for the whole feature**: fetch
this daily, store `shortName → clearName`, and a renamed or added service appears without a code change.
Join on `technicalName` (stable) rather than the display name.

Everything below was then verified by asking `popularTitles` with that code and reading the titles back.

---

## 2. US services — verified, `sortBy: POPULAR`, `objectTypes: [SHOW]`

`poster=True` on every row means the first two results carried a `posterUrl` template.

| Code | Service | Top two shows |
| --- | --- | --- |
| `nfx` | Netflix | FROM (2022) · The Body (2026) |
| `amp` | Prime Video | Blade Runner 2099 (2026) · Yellowjackets (2021) |
| `dnp` | Disney+ | VisionQuest (2026) · Only Murders in the Building (2021) |
| `atp` | Apple TV+ | Nocturne (2026) · 12 12 12 (2026) |
| `hlu` | Hulu | Percy Jackson and the Olympians (2023) · The Lowdown (2025) |
| `mxx` | Max | The Gilded Age (2022) · War (2026) |
| `ppp` | Paramount+ Premium | MobLand (2025) · Yellowjackets (2021) |
| `ppe` | Paramount+ Essential | MobLand (2025) · Cupertino (2026) |
| `pct` | Peacock Premium | DIG (2026) · The Good Daughter (2026) |
| `pcp` | Peacock Premium Plus | DIG (2026) · The Good Daughter (2026) |
| `ptf` | Peacock TV Live | Saturday Night Live (1975) · Dateline (1992) |
| `stz` | Starz | Outlander (2014) · Outlander: Blood of My Blood (2025) |
| `acp` | AMC+ | YAGA (2026) · Mad Men (2007) |
| `cru` | Crunchyroll | Kusuriya no hitorigoto (2023) · One Piece (1999) |
| `shd` | Shudder | The Terror (2018) · Tales from the Crypt (1989) |
| `crc` | Criterion Channel | Neon Genesis Evangelion (1995) · Blossoms Shanghai (2023) |
| `mbi` | MUBI | Twin Peaks (1990) · Twin Peaks (2017) |
| `bbo` | BritBox | Blue Lights (2023) · Pride and Prejudice (1995) |
| `epx` | MGM+ | FROM (2022) · The Institute (2025) |
| `sdn` | Sundance Now | The Trip (2010) · Archive X: Unexplained Phenomena (2026) |
| `act` | Acorn TV | Doc Martin (2004) · Detectorists (2014) |
| `hdv` | HIDIVE | The Eminence in Shadow (2022) · Vinland Saga (2019) |
| `rtc` | RetroCrush | Yu-Gi-Oh! (2000) · Street Fighter (1995) |
| `vik` | Rakuten Viki | While You Were Sleeping (2017) · My Hero Academia (2016) |
| `iqi` | iQIYI | The Legend of White Snake (2019) · The Golden Eyes (2019) |
| `wet` | WeTV | 9-1-1 (2018) · Love After Lockup (2018) |
| `hoc` | Hoichoi | Hostel Days (2022) · 1971: The Year That Music Changed Everything (2021) |
| `tbv` | **Tubi TV** | The Story of Film: An Odyssey (2011) · Pride and Prejudice (1995) |
| `ptv` | Pluto TV | Tracker (2024) · Survivor (2000) |
| `rkc` | The Roku Channel | The Story of Film: An Odyssey (2011) · YAGA (2026) |
| `plx` | Plex | The Story of Film: An Odyssey (2011) · Ghosts (2021) |
| `plf` | Plex Live TV | Mistletoe Murders (2024) · NCIS (2003) |
| `hop` | Hoopla | The Story of Film: An Odyssey (2011) · Doctor Who (2005) |
| `knp` | Kanopy | Doctor Who (2005) · Babylon Berlin (2017) |
| `vdu` | Fandango At Home | FROM (2022) · MobLand (2025) |
| `vuf` | Fandango at Home Free | The Rainmaker (2025) · The Twilight Zone (1959) |
| `ytr` | YouTube Premium | Good Mythical Morning (2012) · Wayne (2019) |
| `yfr` | YouTube Free | Taskmaster (2015) · Magnum, P.I. (1980) |
| `fuv` | fuboTV | FROM (2022) · MobLand (2025) |
| `phl` | Philo | FROM (2022) · South Park (1997) |
| `stv` | **Sling TV** | **empty** — live-linear only, no VOD ranking |

Also present and answering with the same shape (not tabulated): `cts` CuriosityStream, `mnp` Midnight Pulp,
`sft` Shout! Factory TV, `trn` Troma NOW, `kif` Kino Film Collection, `fxn` FXNow, `ten` Tennis Channel,
plus ~90 "Amazon Channel" / "Apple TV channel" variants (`app`, `ppa`, `szt`, `hda`, `kca`, `hya`, `alb`,
`ufa`, `oua`, `hmc`, `bsa`, `ifc`, `hva`, `cha`, `lmc`, `sxa`, …). **Use the direct package, not a channel
variant**, for a shelf — the channel rows are the same catalogue reachable through a reseller.

## 3. Film-led services (`objectTypes: [MOVIE]`)

| Code | Service | Top two films |
| --- | --- | --- |
| `mbi` | MUBI | Hundreds of Beavers (2024) · Teenage Sex and Death at Camp Miasma (2026) |
| `crc` | Criterion | Blue Heron (2026) · Miracle on 34th Street (1947) |
| `stz` | Starz | Mutiny (2026) · Michael (2026) |
| `acp` | AMC+ | White Christmas (1954) · Motor City (2026) |
| `shd` | Shudder | The Cycle (2026) · Exit 8 (2025) |
| `ppp` | Paramount+ | Planes, Trains and Automobiles (1987) · Tuner (2026) |
| `cru` | Crunchyroll | Akira (1988) · Street Fighter II: The Animated Movie (1994) |

---

## 4. Regional services (the ones the US list cannot show)

| Region | Code | Service | Top two shows |
| --- | --- | --- | --- |
| GB | `ntv` | Now TV | FROM (2022) · War (2026) |
| GB | `skg` | Sky Go | FROM (2022) · The Rehearsal (2022) |
| GB | `itv` | ITVX | Yellowjackets (2021) · The Hunting Wives (2025) |
| GB | `al4` | Channel 4 | Parks and Recreation (2009) · Dexter (2006) |
| GB | `bbc` | BBC iPlayer | Honey (2026) · Strike (2017) |
| CA | `crv` | Crave | The Good Daughter (2026) · The Hunting Wives (2025) |
| AU | `stn` | Stan | The Good Daughter (2026) · The Hunting Wives (2025) |
| AU | `bng` | BINGE | DIG (2026) · Ludwig (2024) |
| DE | `jyn` | Joyn | Andromeda (2000) · NCIS (2003) |
| BR | `gop` | Globoplay | The Chosen (2019) · FROM (2022) |
| IN | `zee` | Zee5 | Aindham Vedham (2024) · Rudravanam PS (2026) |
| IN | `jhs` | JioHotstar | Bigg Boss (2006) · Student of the Year: After Dark (2026) |

**CBC Gem is not in the Canadian package list** — a gap, not a typo.

---

## 5. Corrections to `TITLE-CARDS.md`

The first doc's nine codes were right, but two labels were wrong and one code should not ship:

| Was | Is |
| --- | --- |
| `pmp` → "Paramount+" | **`ppp`** = Paramount+ Premium, **`ppe`** = Essential. `pmp` still answers (legacy alias) but is **not** in the package list — do not ship it |
| `pcp` → "Peacock" | **`pct`** = Peacock Premium (386), **`pcp`** = Peacock **Premium Plus** (387), **`ptf`** = Peacock TV Live. The tiers return the same ranking today, but the label must match the tier |
| — | Tier variants exist for other services too (`nfa` Netflix Standard with Ads, `slo`/`slb` Sling Orange/Blue). Pick the plain package unless the tier is the point |

---

## 6. Services JustWatch does not carry — TMDB covers them

The TMDB mirror (`/3/watch/providers/*`) has 296 providers with ids and logos; the cross-check found names
in TMDB that have no JustWatch package. Verified by `discover`:

| Service | JustWatch | TMDB provider id | `/discover/tv?with_watch_providers=<id>&watch_region=US` |
| --- | --- | --- | --- |
| **Amazon Freevee** | absent | `1968` | 20 results (Kamen Rider, Detective Conan…) |
| Crackle | absent | `12` | 0 results (no TV catalogue) |
| CBC Gem (CA) | absent | — | — |

So the fallback is: if a service is in TMDB but not in the JustWatch package list, use
`discover?with_watch_providers=<tmdb id>` — it gives the cards, without JustWatch's ranking.

---

## 7. What the verification actually shows (worth designing around)

1. **The free services all lead with the same film.** `The Story of Film: An Odyssey` tops Tubi, Roku, Plex
   and Hoopla; Peacock's two tiers, fuboTV, Philo and Fandango all lead with the same two titles. JustWatch's
   popularity signal for free/AVOD catalogues is much weaker than for subscription ones — label those
   shelves "Popular on Tubi" but do not pretend it is a chart.
2. **One service answers with nothing.** Sling TV returns 200 and an empty list: it is live-linear, so it
   belongs with the live section, not the VOD shelves.
3. **Channel variants explode the list.** ~90 of the 353 US packages are "X Amazon Channel" / "X Apple TV
   channel". A picker built from `packages` must filter to direct packages (or the UI becomes 300 rows of
   the same 40 services).
4. **Regions are not comparable.** 353 packages in the US against 80 in Australia; a code that exists in one
   is a 200-with-empty (or a 422 on the sort) in another — always query `packages(country)` first and treat
   a code as valid only for the region it was listed in.
5. **Every row above carries a poster.** `posterUrl` was present on the first two results for 41 of the 42
   services that returned anything, so the card artwork is not the fragile part; the *ranking* is.

---

## 8. If this is built

```ts
// src/services/services.ts
type Service = { country: string; code: string; name: string; technicalName: string; direct: boolean };
listServices({ country }): Promise<Service[]>          // packages(country) once a day, filtered to direct packages
shelfForService(service, { kind, sort }): Promise<TitleCard[]>   // popularTitles(packages:[code], objectTypes)
```

- Cache the **catalogue** per country for 24 h, the **shelves** for 1–6 h (`CARD-TO-PLAYBACK.md` §6 has the
  resolve-side budgets).
- Keep a curated allow-list of the ~40 services above for the picker's first screen, but read the catalogue
  underneath so a new service appears and a dead code is visible as "200 + empty".
- A 200-with-empty is the signal to demote a service, the same rule `SOURCE-ROTATION.md` uses for dead
  mirrors.
- Each service's shelf header can carry its name; the TMDB provider list supplies a **logo** for the ones it
  knows (`logo_path`), JustWatch supplies none.

## 9. Gaps

- **Codes are still not a contract.** They come from the catalogue, so they can be refreshed — but a tier
  rename (`pcp` moving from Premium to Premium Plus) silently changes what a shelf means. Compare
  `clearName` and `packageId`, not only `shortName`.
- **`sortBy` values confirmed**: `POPULAR`, `TRENDING`, and (per the API's own validation message)
  `RELEASE_YEAR`. Genre filtering remains unproven here too — use TMDB's numeric genres for categories.
- **No viewer numbers, anywhere.** Same as `TITLE-CARDS.md` §8.
- **Crackle, CBC Gem, and Freevee** are outside the JustWatch catalogue; Freevee is recoverable through
  TMDB, the other two are not worth chasing.
