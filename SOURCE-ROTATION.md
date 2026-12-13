# Keeping the list alive: where rotating source lists live, and how to detect dead/new ones

> **Status: the core of §2 is implemented.** Two files, split so the policy is testable without Expo:
>
> - `src/services/videoSearch/sources-policy.ts` — the rules, as pure functions over plain data:
>   `classifyFailure`, `withFailure` / `withSuccess`, `isQuarantined`, `healthRank`, `orderProviders`.
>   Every rule from §2 is there, including the two that exist because the obvious version misbehaved:
>   **every 4xx is definitive, 429 included** (so it fails fast and a working provider takes over), and
>   **`server-error` only quarantines after two distinct titles or three in a row on one**.
> - `src/services/videoSearch/sources.ts` — the registry (`PROVIDERS`: vidlink 10, vixsrc 20, movy 40
>   disabled) and `resolveEpisode()`, which walks providers in health order, keeps a stream from an
>   avoided host as a last resort, rejects a "duration" under five minutes as an advert, and records
>   every outcome against the provider *and the title*.
>
> Tested under `node --experimental-strip-types` (18 assertions): classification of 404/410/429/426/5xx/
> timeout/CF/captcha/geo, the quarantine windows, the distinct-title and three-in-a-row rules, that
> transient never quarantines, that a success clears everything, and that ordering is
> healthy → unknown → quarantined. One assertion failed first and found a real flaw: `lastOkAt: 0` is
> indistinguishable from an epoch-time success, so health now counts successes instead of timestamping
> them.
>
> **The player feeds the health layer.** A stream carries the registry id that produced it; when
> `expo-video` refuses it, the host is added to the avoid set *and* the provider is recorded as failing by
> message — so the 426/429 the phone keeps hitting now taints the provider that answered, not just the CDN.
>
> Not built, and deliberately: persistence across launches, the daily sweep and `status.json`, the four
> discovery feeds (Kunai's status JSON, `tmdb-embed-providers`, CloudStream `plugins.json`, fmhy diffs),
> the movy cipher, and a signed remote registry. §5 remains the spec for those.

Third survey. Markdown only — no `src/` changes. Measured 2026-12-13; scripts in `C:\Users\Chris\pb\`.

The question was: *is there somewhere that keeps a list of rotating APIs, and can we detect new and dead
ones automatically?* Both answers are yes, and one project already ships exactly the machinery — to the
point that its generated artifacts are public and machine-readable. What follows is what exists, what
rules are proven, and what to write when the user says go.

---

## 1. Curated lists that already rotate

### 1a. Kunai's published provider status — a live, machine-readable health list

`KitsuneKode/kunai` publishes a generated status artifact, **verified fetchable today**:

```
https://raw.githubusercontent.com/KitsuneKode/kunai/main/apps/docs/lib/generated-provider-status.json
→ 200, 7.6 KB
{
  "generatedAt": "2026-11-26T17:05:58.268Z",
  "schemaVersion": 1,
  "defaultAttemptBudgetMs": 12000,
  "providers": [
    { "id": "videasy", "upstreamHttp": null, "upstreamReachable": false,
      "resolveStatus": "exhausted", "resolveMs": 30001, "qualifiedForDefaultPlayback": false,
      "failureCode": "cancelled", "streams": 0, "qualities": [], "servers": [],
      "audioLanguages": [], "subtitleLanes": 0, "effectiveStatus": "dead",
      "note": "upstream unreachable — VidKing source cycling was cancelled" },
    { "id": "vidlink", "upstreamHttp": 200, "upstreamReachable": true,
      "resolveStatus": "resolved", "resolveMs": 1373, "qualifiedForDefaultPlayback": true,
      "failureCode": null, "streams": 1, "qualities": ["auto"], "servers": ["VidLink"], …
```

It is written by a scheduled GitHub Action (`.github/workflows/provider-status-sweep.yml`) and published
by a separate script, so **the list of provider ids and their health is diffable day to day**. Their
production roster at that revision, which is a genuinely good seed list:

```
videasy · vidlink · rivestream · vidrock · movy · hianime · animegg · kickassanime · miruro · allmanga · youtube
```

Two ideas worth copying outright:

- **A status document is the interface.** Not logs, not a screenshot: `{generatedAt, schemaVersion,
  providers[]{id, upstreamHttp, upstreamReachable, resolveStatus, resolveMs, qualifiedForDefaultPlayback,
  failureCode, streams, qualities, servers, subtitleLanes, effectiveStatus, note}}`. A UI can sort by it.
- **`generatedAt` moving is itself evidence.** Their docs say a daily freshness update is meaningful even
  when every provider stays healthy — do not suppress it as noise.

### 1b. `tmdb-embed-providers` — a curated template list with its own health probe

`npm i tmdb-embed-providers` (MIT) ships 12 TMDB-keyed templates and **`probeProvider()` / `probeAll()` /
`findLiveProviderIds()`** whose statuses are already the classification we want:
`alive-embed`, `alive-spa`, `cf-challenge`, `http-error`, `dead`.

Its changelog is a rotation log: `autoembed.cc`, `moviesapi.club`, `vidsrc.icu`, `smashy.stream`,
`embed.su` were **removed as dead**; `vidsrc.pm`, `2embed.skin`, `autoembed.co`, `moviesapi.to`,
`nontongo.win`, `smashystream`, `frembed` were **added as verified-alive**. My own probe the same day
(`provider_scan2.py`) found four of the twelve already gone (DNS/SSL/522), which is the point: the list
rotates faster than any doc.

### 1c. Kunai's provider dossiers — the URL shapes, per provider, maintained

`.docs/provider-dossiers/*.md`, one per provider, each with a dated live capability audit, the wire
protocol, headers, and known failure modes. Two examples of what makes them worth tracking:

- **movy** (see §3) documents a whole encrypted protocol, 16 lanes, and the exact headers.
- **vidlink** documents the media dependency and the claim that delivery changes with
  `x-playback-environment` (see §4 for my test of that claim).

This is the closest thing to a maintained specification of the rotating layer.

### 1d. CloudStream extension repos — a community-maintained rotating scraper list

Verified format (`recloudstream/extensions/repo.json`):

```json
{ "name": "Cloudstream providers repository",
  "description": "Cloudstream extension Repository",
  "manifestVersion": 1,
  "pluginLists": ["https://raw.githubusercontent.com/recloudstream/extensions/builds/plugins.json"] }
```

A repo manifest points at a `plugins.json` that lists every provider extension with a version, so it is a
**diffable list of scrapers that the community keeps current**. Caveat: each extension is Kotlin code for
the CloudStream app, not an HTTP API — so it is a **discovery signal** ("a new provider exists, and here is
the site it scrapes"), not something the app can call. Treat a new plugin name as a lead to probe, not as
a source.

### 1e. The lists inside the sources themselves

The most volatile layer of all is *within* a single API: **`movy` offers 16 lanes**, each a different
upstream scraper (`denver, atlanta, phoenix, portland, seattle, miami, boise, paris, cancun, austin,
dallas, delhi, munich, orlando, tampa, berlin`), and `denver` has already been removed from their code
because the upstream answers 404. Likewise `PROVIDER_TEMPLATES` in this repo, VylaTube's "66 sources"
cycle, and the server menus in `OPEN_SERVERS_JS` are all rotating lists that a probe sweep can walk.

### 1f. Already in the repo

- `fmhy.net/video` sections (`SOURCE_SECTIONS`) — the aggregator list, ~106 hosts in `multi-server`.
- `fmhy-site-records.json` — the app's own per-site ok/bad counts and learned templates. This is the
  prototype of the mechanism below; it just has no expiry, no failure classes, and no discovery feed.

---

## 2. Automatic detection: the rules that are already proven

Kunai's docs describe a sweep + quarantine system that has been through several rounds of live failures.
These are the parts worth adopting as-is, because each one exists because the obvious version misbehaved:

**Endpoint quarantine (dead mirrors), by failure class**

| Class | Trigger | Quarantine |
| --- | --- | --- |
| `route-dead` | HTTP 404 / 410 | ~24 h |
| `server-error` | persistent 5xx | ~1 h, but only after **≥2 distinct titles** *or* **≥3 consecutive failures on one title** |
| `transient` | timeout / network | in-memory cooldown only, never persisted |

The "≥3 consecutive on one title" rule exists because normal viewing stays on one title, so the
distinct-title rule alone never fired in practice. Their note is worth quoting: *a success clears the
streak.*

**Every 4xx is definitive at the resolve gate.** They briefly exempted 429 as "a CDN throttling a probe
says nothing about playback" and live testing disproved it: the CDN answered 429 to `GET`, `HEAD` and
ranged `GET` alike, so passing the gate only handed the player a 587-byte nginx error page. **Fail, so a
working provider can take over.** Any future exception needs evidence the stream *plays*, not that a probe
passed.

**Never record negative health for** offline/network-unavailable evidence, user cancellation, or manual
diagnostics. And `unknown` health must rank **alongside healthy**, sorted after it — no data is not
evidence of being broken.

**Ordering:** configured priority first (authoritative, preserved when health ties) → effective health →
median resolve latency. Explicitly "never a speed sort", because predictable ordering is UX.

**Discovery of new ones** — the loops that worked in this repo's own history and in theirs:

1. **Aggregator cycles.** VylaTube's `#embedServerBtn` → "Next Server" walked Cinezo → CineSrc → FlaxMovies
   → nxsha → VidBolt → VidFast → VidLink, and that is how `vidlink.pro` was found. One page, one click per
   candidate, and each press names the next provider.
2. **Harvest player hosts.** Fetch a frontside, extract every cross-origin `<iframe src>` and every host
   that appears in its bundles; new host = new candidate. `playerUrlsForHost()` already does half of this.
3. **Grep bundles for the tells**: `/3/` (a TMDB proxy), `api_key=[0-9a-f]{32}` (a borrowed TMDB key),
   `/api/v1/session`, `attest`, `signCookie`. Those four patterns found `db.wecollege.net/3`, a live TMDB
   key, and the attestation class in one afternoon.
4. **Diff the curated lists**: `generated-provider-status.json` for **new provider ids**,
   `tmdb-embed-providers` releases for added/removed templates, CloudStream `plugins.json` for new
   plugins, `fmhy` sections for new hosts. All four are plain text; a daily diff is cheap.
5. **`robots.txt` / `sitemap.xml`** for route vocabulary before touching a page (`movy.sx` disallows
   `?play=`, which told us where its player was not).

**Validation before promotion** — three gates, all free once an API answers:

1. **It resolves** a known fixture (a movie *and* a TV episode, so a movie-only resolver is exposed).
2. **The stream is the episode**: `duration` from JSON, or segment count × `EXTINF` from the playlist.
   Ads are seconds; episodes are 29 or 60 minutes. This is how `movienerds.site` was confirmed and the
   1.57-minute `aoneroom` clip was rejected.
3. **It is not the same CDN that just failed** — shared player means shared failure (`triedPlayers` already
   does this per site).

**Schedule** that fits the above: daily full sweep; **urgent refresh when a provider transitions to down**
(theirs: re-check a signed hotfix manifest after 15 min instead of 6 h, at most once per 15 min); on-device,
record *use* results continuously and sweep the registry only on launch or weekly.

**Shipping new endpoints without a build.** Kunai solves "hosts rotate faster than binaries ship" with a
signed manifest: per provider `baseUrl`, `mirrors`, `deadServers`, `disabled`, `cryptoOverrides`, Ed25519
signature, revision floor, `expiresAt`, rollback. For an Expo app the same idea is cheap: one JSON document
fetched at launch, with `expo-updates` handling code and the JSON handling URLs.

---

## 3. Correction: movy.sx **is** a source — `api.wecollege.net`

My last note said movy.sx had no stream. That was wrong in substance: the page's ad-only player misled the
probe, but the *provider* is real and documented, and the same host serves the TMDB data found earlier.

- **Backend:** `https://api.wecollege.net` (Fastify), metadata at `https://db.wecollege.net/3`.
- **Shape:** resolver-only (no search), keyed by TMDB id — exactly what this app already has.
- **16 lanes**, each a different upstream scraper (`stillhaven`, `vidzy`, Cloudflare-worker proxies,
  `ridomovies`, `idlix`, `moflix`, `kinoger`, `anikoto` …). Dead upstreams 500 **per lane** with the
  scraper named in the message (`"dallas: title not found on idlix"`).
- **Headers:** `Referer: https://www.movy.sx/`, `Origin: https://www.movy.sx`, `Accept: */*`.
- **Protocol ("STREAMCRYPTO", `enc=2`):**

```http
GET {api}/seed?mediaId={tmdbId}
    → {"seed":"<u32>.<b64>","ttlMs":30000}

GET {api}/{lane}/sources?title={uri_encoded_title}&mediaType={movie|tv}&year={y}
    &totalSeasons={n}&seasonId={s}&episodeId={e}&tmdbId={tmdb}&imdbId={tt}
    &enc=2&seed={seed}
    → base64url ciphertext
```

Decrypt: XOR keystream keyed by `(seed, mediaId)` → magic `mvm1` → UTF-8 JSON
`{sources:[{quality,url,type}], subtitles:[]}`. The keystream is a custom 32-bit-word generator (parity of
the seed length picks an RC4-style 256-entry KSA s-box or a sparse 61-entry s-box), and a **seed is valid
for ~30 s** with a `401 → drop seed, refetch, retry once` recovery. Their port lives in
`packages/providers/src/movy/streamcrypto.ts`; a TypeScript port is a self-contained ~200 lines, exactly
the kind of thing this app already vendors for VidLink's XSalsa20.

**From this machine the API refuses:** `GET /seed?mediaId=326` →
`403 {"error":"forbidden"}` from Fastify (with the right `Referer`/`Origin`), and Cloudflare blocks the bare
request. `GET /zzz/sources` → `404 {"message":"Route GET:/zzz/sources?tmdbId=326 not found"}` proves the
routes exist and the refusal is app-level, not a typo. Same class as the hakunaymatata edges: the protocol
is documented and public, the network is what refuses. **A phone on a residential IP is the test.**

## 4. A claim that did not reproduce

Kunai's docs record (2026-08-24) that VidLink needs `x-playback-environment: webkit`, and that **without it**
`/api/b` returns `deliveryType:"file"` with `requiresProxy` MP4s on `bcdn.hakunaymatata.com` that 429 every
non-browser client, while **with it** delivery switches to a DASH manifest on `sacdn.hakunaymatata.com`
whose CloudFront cookies arrive in `stream.playlistHeaders`.

Tested today, twice (`vidlink_webkit.py`): **no difference.** Both responses were

```
deliveryType: "file" · TTL: 3600 · playlist: null · playlistHeaders: null
360 → bcdn4…?sign=… requiresProxy=False headers={}
720 → bcdn4…?sign=… requiresProxy=False headers={}
```

So either the DASH lane has been retired/gated since that note, or it depends on something else in their
request. Recorded as **not reproduced**, because it matters the other way too: my earlier "the CDN refuses
this machine" conclusion was drawn from `bcdn4`/`bcdn`/`bcdnxw` refusals, and that stands — but it is not
explained by a missing `x-playback-environment` header.

---

## 5. What to write, when the user says go (still read-only)

**`src/services/sources/registry.json`** — one entry per source, data not code:

```json
{ "schemaVersion": 1,
  "providers": [
    { "id": "vidlink", "kind": "resolver", "needsTmdbId": true,
      "movieUrl": "https://vidlink.pro/api/b/movie/{token}?multiLang=1",
      "tvUrl": "https://vidlink.pro/api/b/tv/{token}/{s}/{e}?multiLang=1",
      "token": "nacl-secretbox(tmdbId+be64(now+480))",
      "headers": { "Referer": "https://vidlink.pro/", "Origin": "https://vidlink.pro" },
      "lanes": null, "enabled": true, "priority": 10 },
    { "id": "movy", "kind": "resolver", "needsTmdbId": true,
      "baseUrl": "https://api.wecollege.net",
      "lanes": ["miami","boise","atlanta","austin","delhi","dallas","paris","cancun",
                "munich","orlando","tampa","berlin","phoenix","portland","seattle"],
      "cipher": "streamcrypto/enc2", "seedTtlMs": 30000,
      "headers": { "Referer": "https://www.movy.sx/", "Origin": "https://www.movy.sx" },
      "enabled": false, "priority": 40, "note": "refused from dev network 2026-12-13" }
  ] }
```

**`src/services/sources/status.json`** — written by the sweep, never hand-edited:

```json
{ "generatedAt": "…", "schemaVersion": 1,
  "results": [ { "id": "vidlink", "lane": null, "class": "ok-no-bytes",
                 "httpStatus": null, "resolveMs": 1300, "streams": 2,
                 "durationSec": 1803, "quarantineUntil": null,
                 "evidence": "api 200; CDN 429 from this network; phone verified earlier" } ] }
```

**Sweep, in prose** (no code to be written yet):

1. One fixture movie (`tmdb 603`) and one fixture episode (`tmdb 326 s1e6`), both known-good elsewhere.
2. For each registry entry: resolve → classify (`ok`, `ok-no-bytes`, `definitive-4xx`, `transient`,
   `cf-challenge`, `attestation`, `geo-refused`, `dead-dns`) → write `status.json` with a timestamp.
3. Apply quarantine by class/time from §2; a success clears the streak.
4. Order by `priority` → health → median latency; `unknown` ranks with healthy.
5. Diff the four curated feeds (§2, discovery 4) for **new ids**, and append them to a `candidates.json`
   with `enabled: false` — a human or a fixture resolve promotes them, never the diff alone.
6. When a provider transitions to down, re-check the registry document (urgent refresh) before falling back
   to a slower path.

**Three decisions this doc cannot make for you:**

1. **Where the registry lives.** Bundled JSON is simplest and needs a rebuild to change; a fetched JSON is
   update-free but must be validated (schema + host allowlist) — the signed-manifest lesson from §2.
2. **Whether to adopt a borrowed list** (`generated-provider-status.json`, `tmdb-embed-providers`) as an
   input to discovery, or only as documentation. Borrowing gives free discovery; it also imports someone
   else's outages and priorities.
3. **What counts as "good enough" for promotion.** Today the honest gate is: resolves the fixture, the
   `duration` matches the catalogue, and the phone plays one episode. Everything else is a maybe.
