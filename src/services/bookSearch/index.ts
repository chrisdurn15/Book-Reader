import { BookResult, BookSource, ProviderResult, SearchOptions } from './types';
import { searchLibGen } from './providers/libgen';
import { searchZLibrary } from './providers/zlibrary';
import { TTLCache } from './cache';
import { RateLimiter } from './rateLimiter';

export * from './types';
export { searchLibGen } from './providers/libgen';
export { searchZLibrary, setZLibraryConfig, isZLibraryConfigured } from './providers/zlibrary';
export { TTLCache } from './cache';
export { RateLimiter } from './rateLimiter';

// ---- Isolated state: nothing here touches your existing site searches ----
const cache = new TTLCache<BookResult[]>(5 * 60 * 1000, 200);
const libgenLimiter = new RateLimiter(1500);
const zlibLimiter = new RateLimiter(2000);

export async function searchBooks(
  query: string,
  sources: BookSource[] = ['libgen', 'zlibrary'],
  options: SearchOptions = {},
): Promise<ProviderResult[]> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  return Promise.all(
    sources.map(async (source): Promise<ProviderResult> => {
      const cacheKey = `${source}:${trimmed}:${options.limit ?? 20}`;

      if (!options.skipCache) {
        const cached = cache.get(cacheKey);
        if (cached) return { results: cached, cached: true, source };
      }

      try {
        let results: BookResult[] = [];
        if (source === 'libgen') {
          results = await libgenLimiter.schedule(() => searchLibGen(query, options));
        } else if (source === 'zlibrary') {
          results = await zlibLimiter.schedule(() => searchZLibrary(query, options));
        }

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
