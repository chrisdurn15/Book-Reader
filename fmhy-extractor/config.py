"""Frontsideo configuration for the background extractor.

The extractor renders a frontsideo SPA in a headless browser and reads the embed / direct
stream URLs out of the rendered DOM. Cloudflare gates the frontsides, but a browser (not curl)
completes the JS challenge, so the rendered pages contain the real player links.

`FRONTSIDES` lists the frontsides to try, in preference order. Each has a full search URL and
a per-result player URL. If a frontsideo returns no playable links, the extractor tries the next
one. The domains here were captured from the live fmhy.net /video page on 2026-12-10; fmhy.net is
the authoritative, actively-updated source and these are refreshed when fmhy changes them. A
frontsideo that returns no results simply falls through to the next one.

Search URL templates:
  '{q}' -> the search query. Some sites use '?q=' (GET query string) and some use '/search/?q='
  (path). `search_path` marks which.
"""

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Frontside:
    name: str                 # short id, also the host without scheme
    domain: str               # full host incl. TLD (e.g. '7movies.mn'); fmhy.net is authoritative
    player_url: str           # ?id= replaces the movie id, or a fixed path
    @property
    def search_url(self) -> str:
        return f'https://{self.domain}{self.search_path}'

    search_path: str          # '' for '?q=', '/search' for '/search/?q=', etc.


FRONTSIDES: list[Frontside] = [
    Frontside(name='7movies', domain='7movies.mn', search_path='/search/?q=', player_url='/movie/'),
    Frontside(name='arrowtv', domain='arrowtv.net', search_path='/search/?q=', player_url='/movie/'),
    Frontside(name='toflix', domain='toflix.co', search_path='/search/?q=', player_url='/'),
    Frontside(name='cinezo', domain='cinezo.st', search_path='/search/?q=', player_url='/movie/'),
    Frontside(name='catflix', domain='catflix.mov', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='coreflix', domain='coreflix.tv', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='movienerds', domain='movienerds.site', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='azmovies', domain='azmovies.to', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='reeflix', domain='reeflix.st', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='flixer', domain='flixer.gd', search_path='/search?q=', player_url='/'),
    Frontside(name='111flix', domain='111flix.net', search_path='/search/?q=', player_url='/watch/tv/'),
    Frontside(name='popcorn', domain='popcornmovies.st', search_path='/search?q=', player_url='/watch/movie/'),
    Frontside(name='vuflix', domain='vuflix.co', search_path='/search?q=', player_url='/movie/'),
    Frontside(name='movienig', domain='movienig.ht', search_path='/search?q=', player_url='/movie/'),
]


@dataclass(frozen=True)
class Provider:
    name: str
    host: str
    # The direct provider a frontsideo routes to for non-YouTube/Vimeo streams.
    stream_hosts: tuple[str, ...] = ('vidcloud', 'streamsb', 'embedsito', 'doodstream', 'filemoon')


PROVIDERS: dict[str, Provider] = {
    'vidcloud': Provider('vidcloud', 'https://vidcloud.xyz'),
    'streamsb': Provider('streamsb', 'https://streamsb.net'),
    'embedsito': Provider('embedsito', 'https://embedsito.com'),
    'doodstream': Provider('doodstream', 'https://dood.to'),
    'filemoon': Provider('filemoon', 'https://filemoon.sx'),
}
