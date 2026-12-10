/**
 * DetailMetadata — extract book metadata (format / year / language / cover / size)
 * from the Anna's Archive detail page.
 *
 * Anna's Archive (2025 structure) renders detail info in two places:
 *   1. The hidden `book-panel-overview` tab (server-populated HTML), whose text is
 *      "Quick facts ... Format EPUB ... Approx. size 1 GB ... Year 2022 ...".
 *   2. `application/ld+json` <script> blocks (Book + Organization graph) which carry
 *      bookFormat, datePublished, inLanguage, image.
 *
 * Returns a best-effort metadata object even when the file isn't downloadable yet
 * (the download flow itself is gated behind an account and will be captured from the
 * rendered page separately).
 */

export interface DetailMetadata {
  format: 'EPUB' | 'PDF' | 'FB2' | 'MOBI' | 'unknown';
  year: number | null;
  language: string;
  cover: string | null;
  size: number | null;
  description: string;
}

const FORMAT_NORMALIZE: Record<string, DetailMetadata['format']> = {
  epub: 'EPUB',
  pdf: 'PDF',
  fb2: 'FB2',
  mobi: 'MOBI',
};

/**
 * Parse the raw Anna's Archive detail page HTML into metadata.
 *
 * `baseUrl` is used to resolve relative cover/image URLs to absolute ones.
 */
export function parseAnnasDetailHtml(html: string, baseUrl: string): DetailMetadata {
  const result: DetailMetadata = {
    format: 'unknown',
    year: null,
    language: '',
    cover: null,
    size: null,
    description: '',
  };

  // --- Overview tab (server-populated) ---
  const mainIdx = html.indexOf('main class="main"');
  if (mainIdx !== -1) {
    const main = html.slice(mainIdx);
    const panelIdx = main.indexOf('id="book-panel-overview"');
    if (panelIdx !== -1) {
      const panel = main.slice(panelIdx, panelIdx + 3000);
      const stripped = panel
        .replace(/<[^>]*>/g, ' ')
        .replace(/&[a-zA-Z]+;/g, ' ')
        .replace(/&[^;]+;/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const formatMatch = stripped.match(/Format\s+(\w+)/i);
      if (formatMatch) result.format = FORMAT_NORMALIZE[formatMatch[1].toUpperCase()] ?? result.format;

      const langMatch = stripped.match(/Language\s+([A-Za-z]{2,3})/i);
      if (langMatch) result.language = langMatch[1];

      const sizeMatch = stripped.match(/Approx\. size\s+(\d+)\s*([KMGT]?B)/i);
      if (sizeMatch) {
        const n = parseInt(sizeMatch[1], 10);
        const unit = sizeMatch[2].toUpperCase();
        const factor = unit === 'GB' ? 1e9 : unit === 'MB' ? 1e6 : unit === 'KB' ? 1e3 : 1;
        // Anna's Archive often reports "1 B" for unknown size; treat as null.
        result.size = n === 1 ? null : n * factor;
      }

      const yearMatch = stripped.match(/Year\s+(\d{4})/i);
      if (yearMatch) result.year = parseInt(yearMatch[1], 10);
    }
  }

  // --- JSON-LD (authoritative for format / year / language / cover) ---
  const jsonLd = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)];
  for (const match of jsonLd) {
    try {
      const obj = JSON.parse(match[1].trim());
      if (!obj || obj['@type'] !== 'Book') continue;

      if (obj.bookFormat) {
        const norm = FORMAT_NORMALIZE[obj.bookFormat.toLowerCase()];
        if (norm) result.format = norm;
      }
      if (obj.datePublished) {
        const y = parseInt(String(obj.datePublished), 10);
        if (!isNaN(y)) result.year = y;
      }
      if (obj.inLanguage) result.language = obj.inLanguage;
      if (obj.image) result.cover = obj.image;
      if (obj.description) result.description = obj.description;
    } catch {
      // ignore malformed JSON
    }
  }

  return result;
}

/**
 * Fetch the detail page for a book and parse its metadata.
 *
 * `baseUrl` is the mirror domain (e.g. `https://annas-archive.is`). The detail
 * URL is `/books/<id>-<slug>-<id>`.
 */
export async function fetchDetailMetadata(
  bookId: string,
  baseUrl: string,
  options: { userAgent?: string } = {},
): Promise<DetailMetadata> {
  const ua = options.userAgent ?? 'Mozilla/5.0 (compatible; BookReader/1.0)';
  const detailUrl = `${baseUrl}/books/${bookId}`;
  try {
    const res = await fetch(detailUrl, {
      method: 'GET',
      headers: { 'User-Agent': ua, Accept: 'text/html' },
    });
    if (!res.ok) return { format: 'unknown', year: null, language: '', cover: null, size: null, description: '' };
    const html = await res.text();
    return parseAnnasDetailHtml(html, baseUrl);
  } catch {
    return { format: 'unknown', year: null, language: '', cover: null, size: null, description: '' };
  }
}
