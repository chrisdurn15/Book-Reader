/**
 * Curated mirror lists for the book sources.
 *
 * IMPORTANT: these domains rotate. The list is a *seed*: `src/services/libgen.ts` reorders it by
 * measured health (a mirror that fails is skipped for 10 minutes, a 404 on search for 24 hours), so
 * the order here is only the starting opinion. Never hardcode a domain in a request path — read
 * `libgenMirrorList()` instead.
 *
 * Verified 2026-12-13 from a plain HTTP client: libgen.la and libgen.vg answer search and download;
 * libgen.is/.rs/.st are the same host (one IP) and refused connections; libgen.li/.bz refused too;
 * libgen.gs and libgen.pm no longer resolve at all.
 */

export type MirrorType = 'libgen' | 'zlibrary';

export interface MirrorEntry {
  type: MirrorType;
  /** Full https URL used for search / health checks. */
  url: string;
  /** Lower priority number = tried first. */
  priority: number;
}

export const LIBGEN_MIRRORS: MirrorEntry[] = [
  // Verified working 2026-12-13 (search 200 with 25 rows, download resolves to cdnN.booksdl.lc).
  { type: 'libgen', url: 'https://libgen.la', priority: 1 },
  { type: 'libgen', url: 'https://libgen.vg', priority: 2 },
  // Kept as fallbacks: they were the historical hosts and may answer from other networks.
  { type: 'libgen', url: 'https://libgen.is', priority: 3 },
  { type: 'libgen', url: 'https://libgen.li', priority: 4 },
];

// Z-Library mirrors.
export const ZLIBRARY_MIRRORS: MirrorEntry[] = [
  { type: 'zlibrary', url: 'https://1lib.rs', priority: 1 },
  { type: 'zlibrary', url: 'https://1lib.fr', priority: 2 },
];

/** Every mirror across all sources, seed list. */
export const ALL_MIRROR_SEEDS: MirrorEntry[] = [...LIBGEN_MIRRORS, ...ZLIBRARY_MIRRORS];

// Realistic browser User-Agents rotated per request.
export const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:123.0) Gecko/20100101 Firefox/123.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:123.0) Gecko/20100101 Firefox/123.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36',
];

export function getRandomUserAgent(): string {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}
