"""Render a frontsideo page and extract the playable embed / direct stream URLs.

The page is a client-side SPA behind a Cloudflare challenge. A headless browser completes the
challenge by executing the challenge JS, then renders the movie card with an embedded player.
The player is either:

  * an <iframe> pointing at a YouTube / Vimeo embed (played in the system browser), or
  * a link carrying a direct provider URL (vidcloud / streamsb / ...) played through a proxy
    in the system browser.

This module does the rendering and the DOM walk. The HTTP server in server.py is what the app
talks to; the extraction logic here is shared so the CLI and the server behave identically.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlsplit
import time

# Direct upload providers a frontsideo can route to. These need a browser proxy, not a media
# player, because the frontsideo streams the source through its own CDN (with hotlink guards).
DIRECT_PROVIDER_RE = re.compile(
    r'^https?://(?:www\.)?(vidcloud(?:\.xyz|\.net)?|streamsb\.net|embedsito\.com|'
    r'doodstream\.com|dood\.to|filemoon\.sx|fembed\.video|fembed\.io|votef\.[a-z]+|'
    r'slideslive|2embeds|solidtorrents|videopk|filelions)\.[a-z0-9.-]+',
    re.IGNORECASE,
)

YOUTUBE_RE = re.compile(r'^https?://(?:(?:www\.)?youtube\.com/embed/|youtu\.be/)', re.IGNORECASE)
VIMEO_RE = re.compile(r'^https?://player\.vimeo\.com/video/', re.IGNORECASE)


async def extract_movie_urls(page: Page, movie_id: str, source: str, timeout_ms: int = 45_000) -> dict[str, Any]:
    """Wait for the movie page to render, then return the embed and direct links.

    Returns '{'source': <frontside name>, 'title': ..., 'year': ..., 'urls': [...], 'provider': ...}'.
    `urls` is ordered best-first: YouTube/Vimeo embeds first (they play most reliably in-app),
    then direct provider links.
    """
    url = page.url
    if movie_id and '://' not in movie_id:
        # The card id is a path segment (e.g. /tv/5920), not a query value. Rebuild the URL from
        # the search page host so it becomes https://{host}/<id> instead of appending the id onto
        # the live search path (which renders a broken results page with no player).
        parsed = urlsplit(page.url)
        url = f'{parsed.scheme}://{parsed.netloc}/{movie_id}'
    await page.goto(url, wait_until='domcontentloaded', timeout=timeout_ms)

    # Some frontsides render the player lazily: the detail page only has a "Play" link that
    # navigates to /watch where the real embed iframe loads. Click it and wait for the watch page.
    try:
        await page.click('a[href*="watch"], button:has-text("Play"), a:has-text("Play")', timeout=5_000)
        await page.wait_for_timeout(3_000)
    except Exception:  # noqa: BLE001
        pass

    # Wait for a real playable iframe (skip the Cloudflare "trace" redirect that Cloudflare injects
    # before the provider embed swaps in).
    try:
        await page.wait_for_function(
            r"() => { const iframes = document.querySelectorAll('iframe'); "
            "for (const el of iframes) { const s = (el.getAttribute('src') || el.src || '').trim(); "
            "if (s && !s.includes('cdn-cgi/trace') && /^[a-z]+:\/\//i.test(s)) return true; } return false; }",
            timeout=15_000,
        )
        await page.wait_for_timeout(1_000)
    except Exception:  # noqa: BLE001
        pass

    result = await page.evaluate(_EXTRACTOR_JS)
    return _normalise(result, source)


def _player_urls(urls):
    """Return just the real playable URLs, dropping nav/sidebar links and the Cloudflare trace."""
    real = []
    seen = set()
    for u in urls or []:
        if not u or u in seen:
            continue
        seen.add(u)
        u = u.strip()
        if 'cdn-cgi/trace' in u:
            continue
        if not re.match(r'^https?://', u):
            continue
        # Skip generic nav/sidebar destinations (other /person, /tv-shows, homepage, etc.).
        if re.search(r"/person/|/tv-shows/|/movie-genre/|/genre/", u):
            continue
        # Skip links with no path segment (the frontside's own root: https://host/) - nav, not a player.
        if not u.split('/', 3)[3]:
            continue
        real.append(u)
    return real


def _normalise(result: dict[str, Any], source: str) -> dict[str, Any]:
    # Keep only real playable URLs (drop nav/sidebar links and the Cloudflare trace redirect).
    urls: list[str] = _player_urls(result.get('urls'))
    seen: set[str] = set()
    provider: str | None = None

    for u in urls:
        if u in seen:
            continue
        seen.add(u)
        # Tag the first "kind" of link so the caller can decide how to play it.
        if YOUTUBE_RE.match(u) or VIMEO_RE.match(u):
            provider = 'embed'
        elif DIRECT_PROVIDER_RE.match(u):
            provider = 'direct'

    return {
        'source': source,
        'title': (result.get('title') or '').strip(),
        'year': (result.get('year') or '').strip(),
        'urls': urls,
        'provider': provider,
    }


# The JavaScript that runs inside the page. It walks the rendered DOM and returns every candidate
# link it can find: the embedded player's iframe, the "direct" button's href, and any
# data-provider URL attributes on the player container. Relative hrefs are resolved against the
# page base so they survive the URL filter (the frontsides use relative links for the /watch nav).
_EXTRACTOR_JS = r"""
() => {
  const win = window;
  const $ = (sel) => Array.from(document.querySelectorAll(sel));

  const urls = [];
  const seen = new Set();

  const add = (u) => {
    if (!u) return;
    // Keep the fragment for embeds (e.g. vidrift embed2/play#type=tv&id=...) which carry the video id.
    u = u.trim();
    if (!u || seen.has(u)) return;
    seen.add(u);
    try { u = new URL(u, win.location.href).href; } catch (e) {}
    urls.push(u);
  };

  // 1) Embedded players: iframes pointing at youtube / vimeo / provider iframes.
  $('iframe').forEach((el) => {
    const src = el.getAttribute('src') || el.src;
    if (src) add(src);
  });

  // 2) The big "direct" / "download" button often carries the provider URL in its href.
  document.querySelectorAll('a[href], button, [data-provider-url]').forEach((el) => {
    const d = el.getAttribute('data-provider-url');
    if (d) add(d);
    if (el.tagName === 'A') add(el.getAttribute('href'));
    else add(el.getAttribute('href') || '');
  });

  // 3) Any container with a data-provider-url attribute (common on these frontsides).
  document.querySelectorAll('[data-provider-url]').forEach((el) => add(el.getAttribute('data-provider-url')));

  // 4) The movie title / year, for display.
  let title = '';
  try { title = document.querySelector('h1')?.textContent || ''; } catch (e) {}
  let year = '';
  try { year = document.querySelector('h2')?.textContent || ''; } catch (e) {}

  return { urls, title, year, source: document.domain };
}
"""

_SEARCH_JS = r"""
() => {
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const cards = [];
  const seen = new Set();
  const add = (id, title, year) => {
    if (!id) return;
    id = id.split('?')[0].split('#')[0].trim().replace(/\/$/, '');
    if (!title) title = id;
    if (seen.has(id)) return;
    seen.add(id);
    cards.push({ id, title: title.slice(0, 80), year });
  };
  $$('[data-media-card="true"]').forEach((c) => {
    let href = '';
    try { href = c.getAttribute('data-navigation-href') || ''; } catch (e) {}
    let title = '';
    try {
      const img = c.querySelector('img');
      if (img && img.getAttribute('alt')) title = img.getAttribute('alt');
    } catch (e) {}
    if (!title) {
      try { title = c.textContent || ''; } catch (e) {}
    }
    if (!title || !href) return;
    if (title.replace(/\d+/g, '') === title && /^(Home|Menu|Movies|TV|Shows|Login|Search|Results|Discover|Home\s*&)/i.test(title)) return;
    add(href, title.trim().replace(/\s+/g, ' ').slice(0, 80), '');
  });
  return cards;
}
"""
