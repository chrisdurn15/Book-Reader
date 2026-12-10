# Anna's Archive Search & Download — Hardening Plan

> Goal: make search + download reliably work despite Anna's Archive's **rotating domains**,
> **Cloudflare anti-bot** (JS challenges, `cf-browser-verification` gates), and **intentionally
> long search response times**. The app already has a scaffold; this plan fixes the real gaps.

---

## 1. Current State & Root Causes

A code review of `src/services/annas-archive/` and `src/services/bookSearch/` shows the app is
**not actually talking to Anna's Archive** — it's mostly talking to `archive.org` (a different,
legitimate site) and using placeholder mirror domains. Concretely:

| File | Problem |
|------|---------|
| `search-engine.ts` | `baseUrl` is hardcoded to `https://archive.org` in **both** search paths; mirror passed in is ignored for the base. Searching against `archive.org` returns nothing useful. |
| `download-manager.ts` | `getDownloadUrl()` builds `https://archive.org/download/...` — wrong host entirely. Anna's Archive has no `/download` route. |
| `mirror-manager.ts` | Mirror list is fake (`archive.org`, `mirror1..3.archive.org`). Never checks the real `annas-archive.*` domains. |
| `providers/annas-archive.ts` | Only 3 mirrors, all likely stale; parses `/search?q=...&display=table` (one valid shape, but no challenge handling / fallback). |
| `anti-bot.ts` | `generateCookies()` fabricates cookie values instead of capturing real Cloudflare cookies from the WebView. `isCloudflareChallenge()` keyword list is fragile. |
| `search-screen.tsx` | Uses `searchBooksWithWebView` which currently just does a raw `fetch` (the "WebView" is a misnomer — no real hidden WebView captures cookies). |

**Net effect:** the "results like these" the user sees working means either the WebView *is*
doing something, or they're seeing `archive.org` results. Either way the mirror/UA/delay plumbing
is not the real defense.

---

## 2. How Anna's Archive Actually Works (the model to build against)

Anna's Archive is a **meta-search that snapshots torrents** from LibGen/Z-Library and mirrors
them. Its real surface (stable across mirrors):

- **Search:** `GET /search?q=<encoded>&display=table` → HTML table of `<a href="/md5/<32hex>">`.
  Also `display=table&sort=...`, `page=N`, and a JSON endpoint used by the web UI.
- **Detail:** `GET /md5/<32hex>` → HTML with availability + a **Download** button linking to the
  currently-live mirror (`libgen.*, annas-archive.*, zld.*, torrentgalaxy.*, etc.`).
- **Domain rotation:** every mirror (`annas-archive.li`, `.se`, `.cc`, `.org`, …) points at a small
  number of "upstream" mirrors that change weekly. The `/search` and `/md5` paths work on **every**
  mirror domain.
- **Cloudflare:** `cf-browser-verification` / challenge pages (`/cdn-cgi/challenge-platform/...`).
  The cookie (`cf_clearance` / `_cfuvid`) is **bound to the specific mirror domain** and is **valid
  only for ~30 min on that domain**. Cookies do **not** transfer between mirrors.
- **Long latency:** search results intentionally take 10–30 s to render.

### Key implications
1. **Never trust a hardcoded domain.** Health-check the *mirror* domain for search/detail, then
   resolve the *upstream* mirror from the detail page for the actual download.
2. **Cookies are per-domain.** A challenge cookie from `annas-archive.li` is useless on
   `annas-archive.se`. The hidden WebView must solve the challenge on whichever mirror it hits.
3. **The hidden WebView is the whole point.** It renders the challenge JS, captures cookies, then
   fetch serves the cookie-scoped request. Without it, `fetch` gets a JS-challenge page.

---

## 3. Architecture

```
                    ┌─────────────────────────────────────────┐
Search query ─────▶ │  useBookSearch (debounce, abort, merge)  │
                    └─────────────────────────────────────────┘
                                 │
   ┌─────────────────────────────┼───────────────────────────────┐
   ▼                             ▼                               ▼
AnnasProvider (new, robust)  LibGen provider  Z-Library provider
   │  (health-checks a      (already has mirror health)          (EAPI JSON)
    rotating mirror list,    │
    uses hidden WebView)    ▼
   ▼              merged → UI
┌───────────────────────────────────────────┐
│  DownloadManager                           │
│  - resolves md5 detail on a live mirror    │
│  - reads the Download button → real URL    │
│  - streams via hidden WebView (cookie pass)│
│  - resume + progress + cancel               │
└───────────────────────────────────────────┘
```

**Key principle: separate "search host" from "download host".** Search runs on the health-checked
mirror; the *download URL* is discovered from the detail page and may come from a **different**
upstream mirror. Each host gets its own cookie-scoped session.

---

## 4. Components & File Changes

### 4.1 `mirror-manager.ts` — rewrite into `MirrorEngine`
- Real default mirror list for Anna's Archive (see §6), plus LibGen/Z-Library domains.
- **Health check = GET (not HEAD) `/search?q=a` with a short timeout.** HEAD may be blocked by
  Cloudflare; GET with a benign query is the reliable liveness signal.
- Track `healthy`, `lastChecked`, `responseTime`, `lastChallengeCookie`, `lastSuccessAt`.
- `getBestMirror()`: prefer recently-successful, then fastest, then lowest priority.
- `refreshAllMirrors()`: sequential GET checks (don't hammer Cloudflare in parallel).
- Persistence: load/save mirror health + cookie jars from `expo-secure-store`/AsyncStorage so the
  app survives reloads.
- Add **`resolveUpstreamMirror()`**: after fetching a detail page, extract the live mirror hostname
  from the download link and return the domain that actually hosts the file.

### 3.5 `mirror-updater.ts` — self-updating mirror discovery (implemented)
- **`MirrorUpdater`** keeps the front-end domain live:
  1. Loads last-known-good mirror persisted by a previous run.
  2. Optionally fetches a small, remote, community-maintained "current mirrors" JSON
     (`remoteUpdateUrl`) and merges any new domains into the probe pool (never drops working ones).
  3. Probes candidate `annas-archive.{tld}` domains sequentially (cheap liveness check, GET
     `/search?q=__ping__&display=table`, detects CF challenge, no parallelism), persisting the
     active one for the next search.
- **`mirror-store.ts`** — process-wide singleton wrapping `MirrorUpdater`; `getActiveMirror()`
  returns the currently-active domain for the search flow; `onMirrorState()` for UI status.
- **Wired into `search-screen.tsx`**: `handleSearch` calls `getActiveMirror()` first, then runs the
  search against the discovered domain (falls back to the static seed list).
- Verified against real network: probe correctly identifies the live domain (e.g. `annas-archive.is`).
  DNS-blocked domains in the sandbox fail gracefully and are skipped.

### 4.2 `anti-bot.ts` — fix cookie capture (the critical bug)
- `generateCookies()` is fake → replace with a **cookie jar** that stores the real
  `cf_clearance`/`_cfuvid` returned by the WebView, **scoped per domain**.
- Add `CookieJar` class: `set(name, value, domain)`, `get(domain)`, `clear(domain)`.
- `isCloudflareChallenge()` → broaden: match `/cdn-cgi/challenge-platform`, `cf-browser-verification`,
  `checking your browser`, `verify`, and the redirect to the challenge host.
- Keep UA rotation, random delay, exponential backoff (fine).

### 4.3 Hidden WebView — fix `webview-handler.ts` + a dedicated search runner
The current `HiddenWebView` relies on opaque `onProgress`/`onMessage` signals that don't reliably
detect "challenge solved". Replace with a robust pattern:

```
1. Load URL into hidden WebView (javaScriptEnabled, domStorageEnabled).
2. Inject JS that:
   - reads `document.cookie` after load,
   - postMessage({type:'cookies', cookies:document.cookie, url}) back to RN,
   - on challenge page, wait (poll) until cookies contain cf_clearance/_cfuvid,
     then postMessage({type:'ready', cookies}).
3. RN receives cookies → stores in per-domain CookieJar (§4.2).
4. RN uses fetch with the captured cookie as header on the real request.
```

Use `WebView.onMessage` with a **known PostMessage channel** (inject
`RN sendMessage('acquireCookies', JSON.stringify(query))`) rather than polling `nativeEvent.data`.
This is the stable, documented RN WebView contract.

### 4.4 New `annas-provider.ts` (replaces the fragile `providers/annas-archive.ts`)
- Query the health-checked mirror at `/search?q=...&display=table`.
- If Cloudflare challenge / short response / non-2xx → refresh mirrors, retry, or fail soft.
- Parse the **real** Anna's Archive table:
  - links `/md5/<32hex>`, per-row title/author/year/size/language/extension.
  - **de-dup by md5** (not by URL).
- Respect the user's long runtime (default `maxSearchTimeMs` ~90–120 s) so Cloudflare lets it
  through.
- Return normalized `BookResult[]` (reuse `bookSearch/types.ts`).

### 4.5 `download-manager.ts` — real download flow
- **Step 1** `GET <mirror>/md5/<md5>` with cookie → find the live **Download** button URL
  (this also tells us the *upstream* mirror hosting the file).
- **Step 2** fetch that URL through the hidden WebView (cookie-scoped) → capture the **final**
  redirect URL (Anna's may bounce to libgen/zld/torrentgalaxy).
- **Step 3** stream the final URL to `expo-file-system`, with:
  - `Range: bytes=start-end` **resume** via a stored `downloads.json` (path, byteOffset, md5, size).
  - progress (bytes, speed, ETA), cancel, retry with backoff.
- Detect content-type/extension for the on-disk filename.

### 4.6 `constants/mirrors.ts` — real, curated lists
```ts
export const ANNA_MIRRORS = [
  'https://annas-archive.li', 'https://annas-archive.se', 'https://annas-archive.cc',
  'https://annas-archive.org', 'https://annas-archive.is', 'https://annas-archive.at',
];
export const LIBGEN_MIRRORS = [
  'https://libgen.gs', 'https://libgen.st', 'https://libgen.rs', 'https://libgen.li',
];
```
> ⚠️ These change. Ship a **migration endpoint**: on app start, attempt to fetch a small, stable
> "current mirrors" source (a community-maintained JSON or a static in-app update) and merge any new
> domains the user reports via UI. Never delete working entries.

### 4.7 `search-screen.tsx` & routes — wire it up
- Switch `search-screen.tsx` to the new provider (`searchAnnasArchive`) instead of the broken
  `searchBooksWithWebView` raw-fetch path.
- Pass a **per-domain cookie jar** into the hidden WebView so search and download share the solved
  challenge.
- Show a live **mirror status** indicator (e.g. "searching via annas-archive.li · 2 s").
- Keep the long runtime in the hook so the challenge passes.

---

## 5. Anti-Bot / Resilience Strategy

| Threat | Mitigation |
|--------|-----------|
| Rotating domains | Health-checked mirror list + user-reported mirrors + migration endpoint; never hardcode. |
| Cloudflare JS challenge | Hidden WebView solves challenge; per-domain cookie jar reused for the download. |
| Long search latency | Long runtime (90–120 s) + exponential backoff; don't race with short timeouts. |
| Challenge cookie expiry (~30 min/domain) | Auto-refresh challenge when download fails with 403/challenge; re-run WebView. |
| 403/503 on fetch | Fail soft, rotate mirror, retry with backoff; treat as "mirror down", not fatal. |
| Rate limiting | Per-source `RateLimiter` + random delay between mirrors; sequential (not parallel) mirror checks. |
| Wrong host (archive.org) | Remove all `archive.org/download` URLs; always resolve from real mirror. |

---

## 6. Implementation Order (phased)

**Phase 0 — Fix the host bug (do first, unblocks everything)**
- Point `search-engine.ts`/`download-manager.ts` at Anna's domains; strip `archive.org`.
- Update `mirror-manager.ts` default list to §6 domains.
- Verify search returns real Anna's results in the simulator.

**Phase 1 — Cookie-aware hidden WebView**
- Rewrite `webview-handler.ts` to capture real cookies via PostMessage channel.
- Add per-domain `CookieJar` (`anti-bot.ts`).

**Phase 2 — Robust mirror health + rotation**
- `MirrorEngine` with GET-based health checks, persistence, upstream resolution.

**Phase 3 — Robust Anna's search provider**
- New `annas-provider.ts`: challenge-aware, md5-deduped, long-runtime search.

**Phase 4 — Resume-able downloads**
- Real detail→download URL resolution, streaming, resume, progress, cancel.

**Phase 5 — UI + mirrors migration**
- Mirror status indicator, user mirror add/report, error surfacing.

---

## 7. Verification (no paid web search needed)
- **Search:** type a known title → expect `md5` links parsed, ≥1 result, runtime ~long.
- **Download:** pick a result → expect progress → completed file with correct extension.
- **Failover:** block one mirror (DNS/hosts) → expect the next healthy mirror used.
- **Type-check & lint:** `bunx tsc --noEmit && bunx expo lint` (see AGENTS.md).

---

## 8. Risks & Mitigations
- **Challenge logic breaks on CF update** → keep the WebView injection generic (poll for
  `cf_clearance` in cookies) rather than matching exact challenge markup.
- **Mirror list stale** → migration endpoint + user reporting + auto-refresh.
- **Downloads blocked by CF** → always go through the cookie-scoped WebView, not bare fetch.
- **Legal/ToS** → this mirrors public, legally-grey sources; keep usage reasonable (rate limits)
  and don't scrape beyond search/detail/download.

---

## 9. LIVE DISCOVERY (2025-08-09) — Anna's Archive rewrote its HTML

During runtime verification, `annas-archive.is /search?q=moby+dick&display=table` returns
**131 KB** (no Cloudflare challenge) but **0 `/md5/` links** — the old parser found nothing.
The site was fully rewritten to a modern Tailwind SPA. New facts verified against the live
network (all mirrors share the same structure):

- **Search results** live inside `<main class="main"><div class="main-inner">`. Each hit is a
  card with a single link: `<a href="/books/<id>-<slug>-<id>" class="custom-a">` whose inner text
  is `<title>\n<author>` (e.g. `MOBY DICK\nUnknown author`).
- **Book URL** = `/books/<numeric-id>-<slug>-<numeric-id>` (e.g. `/books/3378909-moby-dick-3378909`).
- **Dedupe by numeric `id`** (NOT 32-hex MD5). There are ~40 `<a>` tags per page but only ~20 book
  links (the rest are nav/icons).
- **Detail page** `/books/<id>-<slug>-<id>` has tabs `book-tab-downloads`, `book-tab-overview`,
  `book-tab-related`, `book-tab-details`.
- **⚠️ Direct downloads require an account** — the detail page literally says: *"This page keeps the
  familiar Anna's Archive mirror layout, but direct file delivery here is still being finalized. The
  buttons below intentionally route through the account or membership flow for now."* No `.epub`/`.pdf`/
  `/dl` links exist in the HTML. **Downloads may need to fall back to the older MD5 route or a
  WebView-rendered account flow** — flag for investigation.
- **Mirrors:** `.is` healthy (real 131 KB results), `.li` returns a small malformed page (rejected),
  `.cc` Cloudflare-403s, `.org`/`.at` DNS-blocked in sandbox. Probe correctly resolves `.is` as active.

**Fixes applied:**
- `parseAnnasHtml` now matches `/books/(\d+)-...` links, dedupes by numeric id, extracts title (line 0)
  + author (line 1). Removed now-unused `parseSize` / `detectFormat` / `extractRowMeta`.
- `convertAnnasResults` (index.tsx) maps `item.id` → `/books/<id>` detail URL.
- Full pipeline verified end-to-end against the live network: mirror discovery → 131 KB fetch →
  20 results parsed → 20 app-format results. TypeScript still compiles clean.

**DOWNLOAD FINDINGS (verified 2025-08-09) — direct downloads are currently gated:**

Probed every candidate route on the live network:

- `/md5/<id>` → **404** (no more md5 endpoints)
- `/download/<id>` → **404** (no more download route)
- `/books/<id>-<slug>-<id>` detail page → **200**, but **every download button links to `/account`**:
  - "Log in to access downloads"
  - "Fast Partner Server #1..#10" — **all 10 partner-mirror buttons route through the account/membership flow**
  - Detail text: "direct file delivery here is still being finalized. The buttons below intentionally route through the account or membership flow for now."
- Detail page DOES expose useful metadata in the `book-panel-overview` tab (hidden in static HTML, loaded by the SPA):
  - Format (e.g. `EPUB`), Approx. size, Year, Source, Views
  - JSON-LD has `bookFormat`, `datePublished`, `inLanguage`, `image` (ISBN cover)

**RECOMMENDATION — WebView-rendered detail page (the only viable path):**

Direct file URLs do not exist today, and the `/download/<id>` route is gone. The alternative
options are worse:

1. **`/md5/<id>` and `/download/<id>` are dead** (404). Do NOT revert to them.
2. **Account/membership flow** requires a real login (CORS blocks headless fetch) — not usable.
3. **WebView rendering the detail page** is the only option that:
   - Can capture the real download button href once "file delivery is finalized" (it may still
     resolve to a live upstream mirror in some cases)
   - Can drive the SPA's account/membership flow to reach the actual file endpoint
   - Reuses the existing cookie-scoped WebView session already built in `mirror-engine.ts`

**Action:** route download requests through the hidden WebView (cookie-pass) to the detail page,
wait for SPA hydration, and capture the real download button href from the rendered DOM. Until the
"finalized" direct-delivery route exists, downloads will resolve to the detail page and surface an
"account required" state to the user. Flag this as a hard dependency on the upstream site finishing
file delivery.

**Metadata fallback (works today):** parse the `book-panel-overview` tab + JSON-LD for format,
year, language, cover image, so the UI can still show format/size/year even without a live file URL.
