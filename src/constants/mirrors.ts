/**
 * List of mirrors for various book sources.
 * These can be updated to include new mirrors as they appear.
 */
export const LIBGEN_MIRRORS = [
  'https://libgen.gs',
  'https://libgen.st',
  'https://libgen.rs',
  'https://libgen.li',
];

export const ANNAS_MIRRORS = [
  'https://annas-archive.li',
  'https://annas-archive.se',
  'https://annas-archive.cc',
];

export const ZLIBRARY_MIRRORS = [
  'https://1lib.fr',
  'https://z-library.ec',
  'https://z-library.sk',
];

export type MirrorType = 'libgen' | 'annas' | 'zlibrary';

export interface MirrorConfig {
  type: MirrorType;
  mirrors: string[];
}

export const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:109.0) Gecko/20100101 Firefox/118.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
];

export const getRandomUserAgent = () => USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
