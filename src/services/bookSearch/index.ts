import { BookResult, BookSource, ProviderResult, SearchOptions } from './types';
import { searchLibGen } from './providers/libgen';
import { searchZLibrary } from './providers/zlibrary';
import { searchAnnasArchive } from './providers/annas-archive';
import { TTLCache } from './cache';
import { RateLimiter } from './rateLimiter';

export * from './types';
export { searchLibGen } from './providers/libgen';
export {
  searchZLibrary,
  setZLibraryConfig,
  isZLibraryConfigured,
} from './providers/zlibrary';
export { searchAnnasArchive } from './providers/annas-archive';
export { TTLCache } from './cache';
export { RateLimiter } from './rateLimiter';

const cache = new TTLCache<BookResult[]>(5 * 60 * 1000, 200);

const libgenLimiter = new RateLimiter(1500);
const zlibLimiter = new RateLimiter(2000);
const annasLimiter = new RateLimiter(2500);

export async function searchBooks(
  query: string,
  sources: BookSource[] = ['annas', 'libgen', 'zlibrary'],
  options: SearchOptions = {},
): Promise<ProviderResult[]> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const runners: Record<BookSource, () => Promise<BookResult[]>> = {
    annas: () => annasLimiter.schedule(() => searchAnnasArchive(query, options)),
    libgen: () => libgenLimiter.schedule(() => searchLibGen(query, options)),
    zlibrary: () => zlibLimiter.schedule(() => searchZLibrary(query, options)),
  };

  console.log('[searchBooks] sources:', sources);

  return Promise.all(
    sources.map(async (source): Promise<ProviderResult> => {
      const cacheKey = `${source}:${trimmed}:${options.limit ?? 20}`;

      if (!options.skipCache) {
        const cached = cache.get(cacheKey);
        if (cached) return { results: cached, cached: true, source };
      }

      try {
        const results = await runners[source]();
        if (results.length) cache.set(cacheKey, results);
        return { results, cached: false, source };
      } catch (err) {
        return { results: [], cached: false, source, errors: [String(err)] };
      }
    }),
  );
}

export function clearSearchCache() {
  cache.clear();
}
