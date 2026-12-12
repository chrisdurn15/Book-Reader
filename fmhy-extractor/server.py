"""HTTP API for the frontsideo extractor.

The app calls (plain `fetch`, GET only):
  GET /search?q=insomnia&kind=movies&limit=5
  GET /result/<movie-id>

The server renders the frontsideo SPA in a headless browser and returns the embed / direct stream
URLs. It is stdlib-only on the phone's side; Playwright (the browser) is the only heavy dependency
and it lives on the user's machine.

It runs on a single asyncio event loop. Playwright's browser/context must stay attached to that one
loop, so the HTTP server can't be threaded (each worker thread spins its own loop and Playwright
would raise "attached to a different loop").
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import os
from urllib.parse import parse_qs, urlparse

from asyncio.streams import StreamReaderProtocol
from asyncio.streams import StreamReader, StreamWriter

from .config import FRONTSIDES
from .engine import _SEARCH_JS, extract_movie_urls

log = logging.getLogger('fmhy-extractor')


class ApiServer:
    def __init__(self, host: str = '127.0.0.1', port: int = 8799, browser_path: str | None = None):
        self.host = host
        self.port = port
        self.browser_path = browser_path
        self._browser = None
        self._context = None

    async def _ensure_browser(self) -> None:
        if self._browser is not None:
            return
        from playwright.async_api import async_playwright  # local import so `import server` never needs a browser

        pw = await async_playwright().start()
        self._browser = await pw.chromium.launch(
            headless=True,
            args=[
                '--no-sandbox',  # required on Linux / WSL / Android
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--host-resolver-cache-size=0',  # Chromium's bundled DNS is stale on this host; forces a fresh lookup
                '--host-resolver-rules=MAP * 0.0.0.0',  # route all DNS to the OS resolver (Chromium's stub is stale here)
                '--host-resolver-rules=EXCLUDE-IF-REGISTRY-NATIVE-DNS MAP * 0.0.0.0',
            ],
        )
        self._context = await self._browser.new_context(
            user_agent='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
            viewport={'width': 1280, 'height': 900},
        )
        # Count pages so we can see detached popups (frontsides open login/player popups that
        # page.close() does NOT close) leaking on the shared context.
        self._page_count = 0
        self._detached = []
        self._context.on('page', self._on_page)
        self._context.on('pageclose', self._on_pageclose)

    async def _close_browser(self) -> None:
        for p in list(getattr(self, '_detached', ())):
            try:
                await p.close()
            except Exception:  # noqa: BLE001
                pass
        if self._context:
            self._context = None
        if self._browser:
            await self._browser.dispose()
            self._browser = None

    def _order(self, frontsides):
        # Prefer the frontsides that have worked recently; fall back to config order.
        recent: list[str] = []
        try:
            recent_path = os.path.join(os.path.dirname(__file__), '..', 'fmhy-state.json')
            with open(recent_path) as f:
                recent = json.load(f).get('recent', [])
        except Exception:  # noqa: BLE001
            pass
        wanted = {f.name for f in frontsides}
        ordered = [f for f in recent if f in wanted]
        ordered += [f for f in frontsides if f.name not in {x.name for x in ordered}]
        ordered += [f for f in frontsides if f.name not in wanted]
        return ordered

    def _on_page(self, page):
        self._page_count += 1
        self._detached.append(page)

    def _on_pageclose(self, page):
        self._page_count = max(0, self._page_count - 1)
        try:
            self._detached.remove(page)
        except ValueError:
            pass

    async def _close_all(self) -> None:
        # Detached popups (frontsides open login/player modals) stay attached to the shared
        # context even after the main page is closed; close them so the context doesn't leak.
        for p in list(self._detached):
            try:
                await p.close()
            except Exception:  # noqa: BLE001
                pass
        self._detached.clear()

    async def _snapshot(self):
        return (self._page_count, len(self._detached))

    async def _search(self, movie_id: str | None, query: str, kind: str, limit: int) -> list[dict]:
        await self._ensure_browser()
        query = (query or '').strip()
        if not query:
            return []
        results: list[dict] = []
        page = await self._context.new_page()
        try:
            for fs in self._order(FRONTSIDES):
                if len(results) >= limit:
                    break
                try:
                    await page.goto(fs.search_url + query, wait_until='domcontentloaded')
                    await page.wait_for_timeout(3_000)
                    cards = await page.evaluate(_SEARCH_JS)
                    for card in cards:
                        if len(results) >= limit:
                            break
                        card_id = card.get('id') or card.get('title') or movie_id or query
                        detail = await extract_movie_urls(page, card_id, fs.name)
                        if detail['urls']:
                            results.append({**card, 'title': card.get('title') or card_id, **detail})
                except Exception:  # noqa: BLE001
                    log.warning('search on %s failed', fs.name, exc_info=True)
        finally:
            await page.close()
            await self._close_all()
        return results

    async def _extract_result(self, movie_id: str) -> dict:
        if not movie_id:
            return {}
        # The app derives a slug from the title and passes it here. Search for that slug and return
        # the first card's playable URLs. This avoids re-navigating every frontsideo to a slug URL
        # that never resolves to the real movie page (the old 140s hang).
        for r in await self._search(movie_id, movie_id, 'movies', 1):
            if r.get('urls'):
                return r
        return {}

    def _list(self, kind: str):
        return [f.name for f in FRONTSIDES]

    async def handle_search(self, params: dict) -> dict:
        q = params.get('q', '')
        return {
            'ok': True,
            'kind': params.get('kind', 'movies'),
            'query': q,
            'sources': self._list(params.get('kind', 'movies')),
            'results': await self._search(None, q, params.get('kind', 'movies'), int(params.get('limit', 5))),
        }

    async def handle_result(self, params: dict) -> dict:
        movie_id = params.get('id', '')
        return {'ok': True, 'id': movie_id, 'result': await self._extract_result(movie_id)}

    async def handle_debug(self, params: dict) -> dict:
        # Test-only: report how many pages the shared context holds (to confirm no leak).
        pages, detached = await self._snapshot()
        return {'ok': True, 'pages': pages, 'detached': detached}


def make_handler(api: ApiServer):
    async def handle_client(reader: StreamReader, writer: StreamWriter):
        try:
            line = await reader.readline()
            if not line:
                writer.close()
                return
            parts = line.decode('latin-1').split()
            path = parts[1] if len(parts) > 1 else '/'
            request_path = path  # full request path, keeps the query string
            path = path.split('?', 1)[0]  # stripped path used for routing
            headers = {}
            while True:
                header = await reader.readline()
                if not header:
                    break
                if header == b'\r\n':
                    break
                key, _, value = header.decode('latin-1').partition(':')
                headers[key.strip().lower()] = value.strip()
            content_length = int(headers.get('content-length', '0') or '0')
            body = await reader.readexactly(content_length) if content_length else b''
            params = json.loads(body.decode('utf-8') or '{}') if body else {}
            # Merge the query string (for GET requests with no JSON body) into params.
            qs = parse_qs(urlparse(request_path).query, keep_blank_values=True)
            merged = {k: v[0] for k, v in qs.items()}
            params = {**params, **merged}
            if path == '/health':
                payload = {'ok': True}
            elif path.startswith('/search'):
                payload = await api.handle_search(params)
            elif path.startswith('/result'):
                payload = await api.handle_result({'id': path.strip('/').split('/')[-1]})
            elif path.startswith('/_debug'):
                payload = await api.handle_debug(params)
            else:
                payload = {'ok': False, 'error': 'not found'}
            raw = json.dumps(payload).encode('utf-8')
            writer.write(
                b'HTTP/1.1 200 OK\r\n'
                b'Content-Type: application/json\r\n'
                b'Content-Length: %d\r\n\r\n' % len(raw)
            )
            writer.write(raw)
            await writer.drain()
        except (ConnectionResetError, asyncio.IncompleteReadError, Exception):  # noqa: BLE001
            pass
        finally:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass
    return handle_client
