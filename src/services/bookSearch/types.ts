export type BookSource = 'libgen' | 'zlibrary' | 'annas';

export interface BookResult {
  id: string;
  title: string;
  author: string;
  year?: string;
  language?: string;
  extension?: string;
  size?: string;
  coverUrl?: string;
  detailUrl?: string;
  downloadUrl?: string;
  source: BookSource;
}

export interface SearchOptions {
  limit?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  skipCache?: boolean;
}

export interface ProviderResult {
  results: BookResult[];
  cached: boolean;
  source: BookSource;
  errors?: string[];
}
