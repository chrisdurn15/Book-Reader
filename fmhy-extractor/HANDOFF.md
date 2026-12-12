# HANDOFF NOTE - fmhy-extractor background server

> **STALE (kept for history).** The native boot launcher and the `FmhyReadyHint` wiring described
> below were removed from the app; it no longer starts this server at all. See `../../HANDOFF.md` in
> the repository root for how the video feature works now. `server.py` itself is still functional and
> is used only when `EXPO_PUBLIC_FMHY_API_URL` is set.

**Status:** WORK COMPLETED and verified. (This note was written while the server was still under repair.)
**Author:** assistant.
**Next agent:** server.py is clean and correct. Nothing to fix here.

## Goal (big picture, from user)
Add a video function to the Book-Reader app (Expo/React Native) with search + streaming + download,
like the books feature. Internet Archive is one source (already coded). User wants an fmhy.net-sourced
third-party list of streamable/downloadable video frontsides, rendered by a **background server** on the
user's machine that the app talks to via a tiny JSON API, and played in an in-app player.

## Current state - DONE
- `server.py` is CLEAN and correct. The committed code is the `reader.readline()` version, which parses
  the request line properly (parses `/health` correctly). No debug prints, single `make_handler`.
- The HTTP API (all GET, plain `fetch` from the app):
  - `GET /health` -> `{"ok":true}`
  - `GET /search?q=...&kind=movies&limit=5` -> `{ok, kind, query, sources, results:[{id,title,url,...}]}`
  - `GET /result/<id>` -> `{ok,id,result:{urls:[...]}}`
- Runs on a single-loop `asyncio.start_server` (one event loop). Playwright's browser/context must stay
  attached to that one loop, so it's not threaded. `run.py` builds the namespace package in memory and
  execs `server.py`.
- **Verified over real sockets:** `/health` -> ok, `/search?q=insomnia` returns real frontsideo results
  (7movies -> vidrift embed), `/result/5920` returns playable URLs, and the server stays alive after a
  search.
- **App wiring:** `src/app/videos.tsx` has the Movies/TV/saved tabs, Internet Archive + Commons +
  Frontsideo source chips, in-app video player, and downloads. Boot is handled by the native
  `fmhy-extractor-launcher` background task (spawns `python run.py` on cold start) plus a JS
  `spawnFmHy()` that spawns on video-tab switch. Ready/error state is shown via `FmhyReadyHint`.
  No type errors for any fmhy code.
- **Browser dependency:** Playwright's chromium browser is installed at
  `C:\Users\Chris\AppData\Local\ms-playwright\` and Playwright finds it automatically. If search
  returns empty after an install, launch with `PLAYWRIGHT_BROWSERS_PATH` pointed there.

## Test harness notes (historical - for reference)
- A bare mock-reader test fails (empty response) because the protocol reads via the base class's feed_data
  path, not a manual readline. A real-socket e2e test must wrap the factory to adapt
  `(request, client_address)` -> `(reader, writer)` and set a loop in the thread, OR use the
  single-loop asyncio server from `run.py` (preferred).

## Files in fmhy-extractor/
Core: `server.py`, `config.py`, `engine.py`, `run.py`, `__init__.py`.
Tests: `test_proto.py`, `test_browser.py`, `test_extr.py`, `test_live.py`, `test_search2.py`.
Integration: `with-fmhy-boot-plugin/` (native boot task), `live_sites.txt` (research reference).
Scratch files were removed during cleanup.

## Next action
None. If the user wants more, consider: a proper e2e socket test in the harness, or verifying the
native boot launcher on-device.
