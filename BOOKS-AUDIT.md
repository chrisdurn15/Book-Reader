# Books audit: what's broken, what to cut, what to upgrade

**Status: implemented 2026-12-13.** The two bugs are fixed, the Anna's Archive stack is deleted, and the
dead `/book-search` chain is gone. What changed, verified live at the end of the work:

| Change | Where |
| --- | --- |
| Mirror list: `libgen.la` + `libgen.vg` first, dead hosts dropped | `src/constants/mirrors.ts` |
| One shared LibGen module: search, table parsing, health, download chain | `src/services/libgen.ts` (new) |
| Download resolves `get.php?md5=` → `key=` → `cdnN.booksdl.lc` (retries with a fresh key on 502) | `src/services/libgen.ts` |
| Column-based parsing (9-cell table), title no longer picks up tooltip attributes | `src/services/libgen.ts` |
| LibGen results now carry author, year, language, pages, real size | `src/app/index.tsx` `libgenResult()` |
| Anna's Archive removed: source, UI paths, hidden WebView, download branch, mirror list | `index.tsx`, `constants/mirrors.ts` |
| 16 files deleted (8 Anna's services, 8 `bookSearch`/legacy screens) + `plans/annas-archive-plan.md` | — |

Live check (`node --experimental-strip-types`, real network): **26 rows** for two different queries with
author/year/size/format parsed, and a download that answers **206** with `PK\x03\x04` — a real EPUB.
`npx tsc --noEmit` clean; the new files lint clean; `index.tsx` keeps only its 26 pre-existing
React-Compiler errors.

Not done from the plan below: **step 7, Open Library covers**, which is the visible upgrade left on the
table, and a device test of the download through `FileSystem.createDownloadResumable`.

---

Read-only survey. **No `src/` file has been changed** — this is the plan, with the exact edits named.
Measured 2026-12-13; probes in `C:\Users\Chris\pb\` (`libgen_probe*.py`, `libgen_download.py`,
`libgen_resolve.py`, `libgen_table.py`, `bookcovers.py`).

Two bugs and two piles of dead weight. The bugs are small and precise; the weight is large.

---

## 1. The verdict in one paragraph

**LibGen works, but the app can't reach it.** The two hosts that answer today — `libgen.la` and
`libgen.vg` — are not in the list the search uses, so every LibGen search returns nothing. And even when
search finds a row, the download hands an **HTML page** to the downloader instead of a file, because
`/get.php?md5=` is a landing page, not the bytes. Both are fixable in a day. Meanwhile **Anna's Archive is
~1,211 lines across 8 files, wired into 3 screens**, and its entire mechanism (Cloudflare challenge engine,
mirror updater, cookie jar, anti-bot) exists to solve a problem that a working LibGen does not have.

---

## 2. What the mirrors actually do (measured)

| Host | DNS | Search | Verdict |
| --- | --- | --- | --- |
| **libgen.la** | 172.67.155.199 | **200, 25 rows** | **working — use first** |
| **libgen.vg** | 101.99.89.48 | **200, 25 rows** | **working — use second** |
| libgen.is | 193.218.118.42 | connection refused / reset | down from here |
| libgen.rs | 193.218.118.42 | same | down (same IP) |
| libgen.st | 193.218.118.42 | same | down (same IP) |
| libgen.li | 179.43.167.164 | connection fails | down from here |
| libgen.bz | 179.43.167.165 | connection fails | down |
| libgen.gs | **DNS fails** | — | dead |
| libgen.pm | **DNS fails** | — | dead |
| library.lol, libgen.rocks, libgen.space | resolve | connection fails | dead |
| libgen.onl | 104.21.9.42 | 404 on every path | not a LibGen mirror |

`libgen.is`, `.rs` and `.st` are the *same IP*, so they are one mirror wearing three names — which is why
"try the next mirror" has been silently retrying the same dead host in the app's two-address list.

**The search URL that works** (both hosts, `display=table` is what the parsers expect):

```http
GET https://libgen.la/index.php?req=gatsby&columns[]=t&columns[]=a&objects[]=f
    &open=0&res=25&view=simple&phrase=1&display=table
→ 200, ~100 KB, 3 <table>, 25 rows of 9 <td>
```

Row shape, observed on both hosts (columns are stable, which is the useful part):

```
td[0]  <a href="edition.php?id=…">title</a><br>b<br>f <font>5329023</font>   ← title + "b"(?) + publisher + id
td[1]  search word (e.g. "gatsby")
td[2]  author            ("COAY.COM", "海量电子书免费下载", …)
td[3]  year              ("2021" or "")
td[4]  language          ("English")
td[5]  pages             ("0" | "24")
td[6]  size              ("666 kB")
td[7]  Mirrors  (links)
td[8]  (links)
```
The md5 sits in the row's links (`?md5=72757a60f7c1e779aa191261fb13b9a0`).

**The download chain that works** (verified to bytes):

```
GET  https://libgen.la/get.php?md5=<md5>
  → 200, 20,547 B, an HTML "Library Genesis" page whose one useful anchor is
    <a href="get.php?md5=<md5>&key=G5F4AKXMGCYPVIE2">     ← relative, no leading slash
GET  https://libgen.la/get.php?md5=<md5>&key=G5F4AKXMGCYPVIE2      (resolve with the base!)
  → 206, Content-Type absent, body starts "the_great_ga…"      and redirects to
  → https://cdn3.booksdl.lc/get.php?md5=<md5>&k…
  = the file.
```

So the resolution is: **`/get.php?md5=` → scrape the `key=` link → follow it → the final URL is the file.**
A `206` (partial content) and a body that is not `<!DOCTYPE` is the success signal.

---

## 3. The two bugs, exactly

### Bug 1 — search always returns nothing

`src/app/index.tsx:1787` `findLiveLibgenMirror()` walks `LIBGEN_MIRRORS`, which is
`src/constants/mirrors.ts:32`:

```
https://libgen.gs (DNS dead) · https://libgen.st (refuses) · https://libgen.rs (refuses) · https://libgen.li (refuses)
```

None of those work, so `searchLibgen()` (`index.tsx:1798`) returns `[]` before it ever fetches. The same
list is used by `src/services/bookSearch/providers/libgen.ts:5`. Meanwhile the working hosts are sitting in
a *different, hard-coded* array — `CANDIDATE_MIRRORS` at `index.tsx:1758` — used only for download, and it
has `.vg` but not `.la`.

**Fix:** one mirror list, ordered by measured health:

```ts
// src/constants/mirrors.ts
export const LIBGEN_MIRRORS: MirrorEntry[] = [
  { type: 'libgen', url: 'https://libgen.la', priority: 1 },   // verified 2026-12-13
  { type: 'libgen', url: 'https://libgen.vg', priority: 2 },   // verified 2026-12-13
  { type: 'libgen', url: 'https://libgen.is', priority: 3 },   // same IP as .rs/.st — keep one
  { type: 'libgen', url: 'https://libgen.li', priority: 4 },
];
```

Delete `CANDIDATE_MIRRORS` (`index.tsx:1758-1765`) and make `getUrl()` use `LIBGEN_MIRRORS`.

### Bug 2 — the download saves a web page

`src/app/index.tsx:1737-1753`, `getUrl()`:

```ts
const url = m + '/get.php?md5=' + row.md5;
const r = await fetchWithTimeout(url, 8000);
if (r.ok) return { url, size: row.size };     // ← r.ok is true for the HTML landing page
```

`/get.php?md5=` answers `200` with HTML, so the "file URL" handed to the downloader is a page. **Fix:** add
the resolution step:

```ts
async function resolveLibgenFile(mirror: string, md5: string): Promise<string> {
  const landing = `${mirror}/get.php?md5=${md5}`;
  const html = await (await fetchWithTimeout(landing, 8000)).text();
  const keyHref = html.match(/href="(get\.php\?md5=[a-f0-9]{32}&key=[^"]+)"/i)?.[1];
  if (!keyHref) throw new Error('no key link');
  const keyed = new URL(keyHref, landing).toString();      // ← must be resolved against the landing page
  const head = await fetch(keyed, { headers: { Range: 'bytes=0-0' } });   // follows the cdn redirect
  const ct = head.headers.get('content-type') ?? '';
  if (!head.ok || ct.startsWith('text/html')) throw new Error(`not a file (${head.status} ${ct})`);
  return head.url;                                          // final URL on cdnN.booksdl.lc
}
```

Three details that will bite if skipped: the `key=` href is **relative** (`get.php?…`, no slash) so it must
be resolved against the landing URL; the CDN answers **206**, not 200, on a ranged request; and the CDN's
response has **no `content-type`**, so "is it HTML" must be checked by the *body's* first bytes or by
`head.url` — a 4-second `Range: bytes=0-0` probe plus a `<!DOCTYPE` check is the pragmatic test.

### Bug 3 (small) — the parser guesses where it could index

`parseLibgenHtml` (`index.tsx:1676`) and `parseLibGenHtml` (`bookSearch/providers/libgen.ts:74`) both hunt
for cells matching `^(19|20)\d{2}$`, an extension list, a size regex and a language list. With
`display=table` the columns are fixed (§2), so the same result comes from `cells[2]`, `cells[3]`,
`cells[4]`, `cells[5]`, `cells[6]` — with the heuristics kept only as a fallback when a row has ≠9 cells.
That removes the class of bug where a title that looks like a year is parsed as one.

---

## 4. Anna's Archive: the removal inventory

The user's call is right and the cost is small, but it is spread across 3 screens. Everything below is
reachable only through Anna's Archive's own stack.

**Files to delete (8 + 1 plan):**

| File | Lines |
| --- | --- |
| `src/services/annas-archive/annas-search-service.ts` | 145 |
| `src/services/annas-archive/mirror-engine.ts` | 211 |
| `src/services/annas-archive/mirror-updater.ts` | 238 |
| `src/services/annas-archive/mirror-store.ts` | 23 |
| `src/services/annas-archive/detail-metadata.ts` | 119 |
| `src/services/annas-archive/download-manager.ts` | 230 |
| `src/services/annas-archive/anti-bot.ts` | 57 |
| `src/services/bookSearch/providers/annas-archive.ts` | 188 |
| `plans/annas-archive-plan.md` | 252 |
| **total** | **1,463** |

(plus `cookie-jar.ts`, imported at `index.tsx:1893`, which is not in the file listing above — delete it too)

**Edit sites:**

| Site | What goes |
| --- | --- |
| `src/app/index.tsx:1889-1905` | the `// === ANNAS ===` block and its four imports |
| `src/app/index.tsx` `searchAnnas()` and its call sites | the source branch; `SourceKey` loses `'annas'` (line 1351) |
| `src/app/index.tsx:2039` | `entries: typeof ANNA_MIRRORS` in a debug/state object |
| `src/app/index.tsx:2702` | the source defaults map (`annas: true`) |
| `src/components/search-screen.tsx:24,26,27,28,54` | `ANNA_MIRRORS`, `getActiveMirror`, `searchViaWebView`, and the mirror loop |
| `src/components/book-detail-screen.tsx:19,20` | `downloadBook`, `getDownloadStats`, `DownloadProgress` — **see §5 before deleting** |
| `src/constants/mirrors.ts:10,20-30,47` | `MirrorType`'s `'annas'`, `ANNA_MIRRORS`, and its spread into the combined list |
| `src/services/bookSearch/types.ts:1` | `BookSource` loses `'annas'` |
| `src/services/bookSearch/index.ts:4,15,23,27,34` | the provider import/export, its rate limiter and defaults |
| `src/hooks/useBookSearch.ts:5,58` | `['annas', 'libgen', 'zlibrary']` → `['libgen', 'zlibrary']` |
| `src/app/book-search.tsx:20` | the source chip |

**What replaces each capability:**

| Anna's gave | Replacement |
| --- | --- |
| search | LibGen search, fixed (§3) |
| detail metadata (title/author/year/size) | LibGen's own table columns — they are all there |
| download | LibGen `key=` chain (§3, Bug 2) |
| Cloudflare handling | not needed: LibGen's mirrors are not challenged (both answered plainly, repeatedly) |
| rotating mirrors | keep the *idea*: the mirror list stays data, health-checked, ordered (`SOURCE-ROTATION.md`) |

---

## 5. Do this before the download-manager is deleted

`download-manager.ts` is the only place with **progress reporting, resume and error states** for a book
download, and `book-detail-screen.tsx` renders them. Its Anna's-specific parts are small (visit the detail
page, scrape the download button); the rest is generic.

Port, don't lose:

1. `DownloadProgress { receivedBytes, totalBytes, pct }` + a listener/state hook,
2. retry with backoff on a failed transfer,
3. cancel,
4. saved-file naming from `title · author · extension`,
5. the "already downloaded" check.

Then delete `download-manager.ts` and point `book-detail-screen.tsx` at a small
`src/services/bookDownload.ts` that takes a resolved URL (from §3) plus metadata. That keeps the only part
of Anna's stack that was actually good, and is the difference between "download works" and "download works
and the user can see it".

---

## 6. Trim, beyond Anna's

| Dead weight | Evidence | Action |
| --- | --- | --- |
| **The whole `/book-search` stack** | `src/app/book-search.tsx` (183) + `src/hooks/useBookSearch.ts` (86) + `src/services/bookSearch/` (373 after Anna's is out) + `detailFetcher.ts` (77) = **~719 lines**, and **nothing navigates to `/book-search`** (no reference to the route outside its own files) | either delete, or make it the one implementation and delete the inline copy in `index.tsx` (§7, option B) |
| **Two LibGen implementations** | `index.tsx:1676-1815` (~140 lines inline) vs `bookSearch/providers/libgen.ts` (216) | one |
| **Two mirror lists** | `constants/mirrors.ts` vs `CANDIDATE_MIRRORS` (`index.tsx:1758`) | one |
| **`mirror-updater.ts` fetches a repo that does not exist** | `raw.githubusercontent.com/BookReader/annas-mirrors/main/mirrors.json` (`mirror-updater.ts:48`) | deleted with Anna's |
| **Dead mirror entries** | `.gs`, `.pm` do not resolve; `.is/.rs/.st` are one host | prune (§3) |
| ZLibrary | present but off by default (`index.tsx:2702`), auth-gated | leave; not part of this |

**`index.tsx` is 4,101 lines** and holds 14 sources, three parsers, the download plumbing and the UI. Even
after this, LibGen+downloads should move out of it: the file is where the next bug will hide.

---

## 7. Upgrade list, ordered by value per hour

**A. Covers and descriptions for LibGen rows — verified, keyless.**
LibGen returns no cover and no description, which is why those rows look bare. Open Library answers
keylessly and returns exactly what is missing:

```
GET https://openlibrary.org/search.json?q=gatsby&limit=2&fields=title,author_name,first_publish_year,cover_i,key
→ "The Great Gatsby" | ["F. Scott Fitzgerald"] | 1920 | cover_i=10590366 | key=/works/OL468431W

GET https://covers.openlibrary.org/b/id/10590366-L.jpg      → 200, a real JPEG
```
Match LibGen `title + author` → Open Library hit → show `cover_i` and `first_publish_year`. Cache per title.
(Google Books is **not** usable anonymously right now: `429 Quota exceeded … per day` on the shared project.
Only with a key of your own.)

**B. One download path with progress (§5).** The largest perceived improvement for the least code.

**C. A search result that says what it is.** After §6, a row should show: format badge (`EPUB`/`PDF`), size,
year, language, source, and a cover if §7A found one. Today the row carries `LibGen MD5: …` and
`Mirror: libgen.la` as two of its `detail` lines — internal plumbing shown to the user.

**D. Mirror health, learned.** Reuse the rule from `SOURCE-ROTATION.md`: mark a mirror down for 10 minutes
after a network failure, 24 h after a 404 on search, and always put the last-known-good first. `mirrorHealth`
already exists in `bookSearch/providers/libgen.ts:9` — it just needs to be shared with the inline copy.

**E. Format filter.** `extension` is already parsed; a `EPUB only / PDF only` toggle in the search sheet is
one line of filter over results, and it is what people actually want from a book search.

**F. Read-in-app for what LibGen gives.** LibGen serves EPUB/PDF; if the reader can open EPUB already, the
"download then import" step can be one tap. *(Needs checking against the reader before promising — not
surveyed here.)*

---

## 8. Order of work (each step independently shippable)

| # | Step | Acceptance |
| --- | --- | --- |
| 1 | Mirror list (§3, Bug 1) | searching "gatsby" returns 25 rows from `libgen.la`; logging shows which mirror answered |
| 2 | Download resolution (§3, Bug 2) | a row downloads a real `.epub`/`.pdf` whose first bytes are ZIP/`%PDF`, not `<!DOCTYPE` |
| 3 | Column parsing (§3, Bug 3) | the same 25 rows show author/year/language/size from a 9-cell table; a row with a non-standard column count still parses |
| 4 | Delete Anna's (§4) | `grep -ri anna src/` returns nothing; the app builds; search/download still work; no screen references a mirror engine |
| 5 | Port the download UX (§5) | progress bar, retry, cancel, and the file saved under its own name |
| 6 | Trim `/book-search` (§6) | either the route is gone, or `index.tsx` uses it — not both exist |
| 7 | Enrichment (§7A) | LibGen rows show a cover and a description when Open Library knows the title |

Steps 1–3 are the bug fix and are worth doing together; 4 is a deletion; 5–7 are the upgrade.

---

## 9. Risks

1. **The mirror list will rot again.** That is the lesson of this audit: the list the app shipped was 4/4
   dead, and the working hosts were in a different array used only for downloads. Whatever ships must be
   *one* list, ordered by measured health, with the probe result visible in a log line.
2. **`libgen.la` is behind Cloudflare** (IP `172.67.x`). It answered plainly today, from this network. On
   mobile it may challenge; the honest fallback is `.vg` and then a clear "no mirror answered" state rather
   than an empty list.
3. **The `key=` page is one redirect away from an ad.** `/get.php?md5=` landing pages on the LibGen family
   often link to ads.php / sponsors alongside the file. Resolve the **`key=`** anchor by pattern, never "the
   first link on the page".
4. **Anna's removal touches the detail screen's download button**, which is the *only* place book downloads
   are shown to have progress. Deleting before porting (§5) will make downloads feel worse even though they
   work better.
5. **Nothing here was tested on the phone.** All of it is plain-HTTP from this machine; the download step in
   particular should be re-checked with the app's own `FileSystem.downloadAsync` on a device.
