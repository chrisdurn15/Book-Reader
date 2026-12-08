import { useCallback, useEffect, useRef, useState } from 'react';
import { BookResult, BookSource } from '@/services/bookSearch/types';
import { searchBooks } from '@/services/bookSearch';

interface UseBookSearchOptions {
  sources?: BookSource[];
  debounceMs?: number;
  limit?: number;
}

export function useBookSearch(
  query: string,
  options: UseBookSearchOptions = {},
) {
  const {
    sources = ['annas', 'libgen', 'zlibrary'] as BookSource[],
    debounceMs = 500,
    limit = 20,
  } = options;

  const [results, setResults] = useState<BookResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const run = useCallback(
    async (q: string) => {
      if (!q.trim()) {
        setResults([]);
        setLoading(false);
        setError(null);
        setWarnings([]);
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setError(null);
      setWarnings([]);

      try {
        const providers = await searchBooks(q, sources, {
          limit,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        setResults(providers.flatMap((p) => p.results));
        setWarnings(
          providers
            .filter((p) => p.errors?.length)
            .map((p) => `${p.source}: ${p.errors!.join('; ')}`),
        );
      } catch (err) {
        if (!controller.signal.aborted) setError(String(err));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [sources, limit],
  );

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void run(query);
    }, debounceMs);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, run, debounceMs]);

  useEffect(() => () => abortRef.current?.abort(), []);

  return {
    results,
    loading,
    error,
    warnings,
    refresh: () => run(query),
  };
}
