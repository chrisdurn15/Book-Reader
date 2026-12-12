"""Launcher for the frontsideo extractor background server.

The package lives in a directory named "fmhy-extractor" (a dash is not a valid
Python identifier), so it is not importable as a normal package. This launcher
creates the namespace package in memory and execs the server module, exposing the
JSON API on 127.0.0.1:8799.

It runs on a single asyncio event loop. Playwright's browser/context must stay
attached to that one loop, so the HTTP server is `asyncio.start_server` (one
loop) rather than `ThreadingHTTPServer` (a worker per connection, each spinning
its own loop and detaching the browser).
"""

from __future__ import annotations

import importlib.util
import logging
import os
import sys
import types
import asyncio

HERE = os.path.dirname(os.path.abspath(__file__))
PKG = 'fmhy_extractor'
PKG_DIR = HERE

# Build the namespace package in memory so the relative imports resolve.
pkg = types.ModuleType(PKG)
pkg.__path__ = [PKG_DIR]
pkg.__package__ = PKG
sys.modules[PKG] = pkg

_log = logging.getLogger(PKG)
_log.setLevel(logging.INFO)
_log.addHandler(logging.FileHandler(os.environ.get('FMHY_EXTRACTOR_LOG', '_fmhy.log')))
log = _log


def _load(name: str, path: str) -> types.ModuleType:
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules[PKG + '.' + name] = mod
    spec.loader.exec_module(mod)
    return mod


def main() -> int:
    server_mod = _load(f'{PKG}.server', os.path.join(PKG_DIR, 'server.py'))
    api_mod = _load(f'{PKG}.config', os.path.join(PKG_DIR, 'config.py'))

    host = os.environ.get('FMHY_EXTRACTOR_HOST', '127.0.0.1')
    port = int(os.environ.get('FMHY_EXTRACTOR_PORT', '8799'))
    api = server_mod.ApiServer(host=host, port=port)
    handler = server_mod.make_handler(api)

    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    try:
        log.info('fmhy extractor listening on http://%s:%s', host, port)
        server = loop.run_until_complete(asyncio.start_server(handler, host, port))
        try:
            loop.run_until_complete(server.serve_forever())
        except KeyboardInterrupt:
            loop.run_until_complete(server.close())
            loop.run_until_complete(server.serve_forever())
    finally:
        loop.run_until_complete(api._close_browser())
        asyncio.run_coroutine_threadsafe(api._close_browser(), loop).result(timeout=15)
        return 0


if __name__ == '__main__':
    sys.exit(main())
