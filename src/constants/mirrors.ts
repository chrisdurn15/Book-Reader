/**
 * Curated mirror lists for the book sources.
 *
 * IMPORTANT: These domains rotate frequently. They are a *starting* list. The
 * runtime MirrorEngine merges in user-reported mirrors and a community-updated
 * list (see plans/annas-archive-plan.md, Phase 6). Never hardcode domains in
 * the request path — always go through the engine.
 */

export type MirrorType = 'annas' | 'libgen' | 'zlibrary';

export interface MirrorEntry {
  type: MirrorType;
  /** Full https URL used for search / health checks. */
  url: string;
  /** Lower priority number = tried first. */
  priority: number;
}

// Anna's Archive — every mirror serves the same /search and /md5 paths.
// These change over time; treat as a seed list.
export const ANNA_MIRRORS: MirrorEntry[] = [
  { type: 'annas', url: 'https://annas-archive.li', priority: 1 },
  { type: 'annas', url: 'https://annas-archive.se', priority: 2 },
  { type: 'annas', url: 'https://annas-archive.cc', priority: 3 },
  { type: 'annas', url: 'https://annas-archive.org', priority: 4 },
  { type: 'annas', url: 'https://annas-archive.is', priority: 5 },
  { type: 'annas', url: 'https://annas-archive.at', priority: 6 },
];

// LibGen mirrors (used as fallback upstreams inside Anna's detail pages).
export const LIBGEN_MIRRORS: MirrorEntry[] = [
  { type: 'libgen', url: 'https://libgen.gs', priority: 1 },
  { type: 'libgen', url: 'https://libgen.st', priority: 2 },
  { type: 'libgen', url: 'https://libgen.rs', priority: 3 },
  { type: 'libgen', url: 'https://libgen.li', priority: 4 },
];

// Z-Library mirrors.
export const ZLIBRARY_MIRRORS: MirrorEntry[] = [
  { type: 'zlibrary', url: 'https://1lib.rs', priority: 1 },
  { type: 'zlibrary', url: 'https://1lib.fr', priority: 2 },
];

/** Every mirror across all sources, seed list. Engine appends user-reported ones. */
export const ALL_MIRROR_SEEDS: MirrorEntry[] = [
  ...ANNA_MIRRORS,
  ...LIBGEN_MIRRORS,
  ...ZLIBRARY_MIRRORS,
];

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
