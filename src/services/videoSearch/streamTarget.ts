// Reading an id and an episode out of a URL, and deciding whether a title answers a query.
//
// The only site-scraping code these used to live beside was the frontside layer, which is gone: playback is
// now TMDB id → VidLink/VixSrc, so what remains is the small amount of URL arithmetic that both need, plus
// the title check that keeps a search honest.

/** The TMDB id a URL is about, in every shape the remaining sources use. */
export function showIdFromUrl(url: string): string | null {
  const s = String(url ?? '');
  // "/tv/326", "/watch/tv/326", "/details/tv/326", "/tv/225119-red-dwarf", "tmdb-tv-326-red-dwarf".
  const direct = s.match(/(?:\/(?:watch\/|details\/)?tv\/|tmdb-tv-)(\d{1,9})(?!\d)/i);
  if (direct) return direct[1];
  // The id after a slug segment: "/tv/red-dwarf/326".
  const slugged = s.match(/\/(?:tv|series|show)\/(?:[a-z0-9][a-z0-9-]*\/)(\d{1,9})(?=[/?#-]|$)/i);
  return slugged ? slugged[1] : null;
}

/** The season and episode a URL is about, in every shape the remaining sources use. */
export function seasonEpisode(url: string): { season: number | null; episode: number | null } {
  const s = String(url ?? '');
  const none = { season: null, episode: null };
  // "?season=1&episode=6", "?s=1&e=6"
  const qSeason = s.match(/[?&](?:season|series|s)=(\d{1,2})/i);
  const qEpisode = s.match(/[?&](?:episode|ep|e)=(\d{1,3})/i);
  if (qSeason && qEpisode) return { season: Number(qSeason[1]), episode: Number(qEpisode[1]) };
  // "/season/1/episode/6" and "/season/1/episode/6/"
  const seg = s.match(/\/season[/=_-]?(\d{1,2})\/episode[/=_-]?(\d{1,3})(?=[/?#]|$)/i);
  if (seg) return { season: Number(seg[1]), episode: Number(seg[2]) };
  // "season-01-episode-06"
  const dashed = s.match(/\bseason[-_ ]?(\d{1,2})[-_ ]?episode[-_ ]?(\d{1,3})\b/i);
  if (dashed) return { season: Number(dashed[1]), episode: Number(dashed[2]) };
  // "s01e06"
  const slug = s.match(/\bs(?:eason)?[-_]?(\d{1,3})[-_ ]?e(?:p(?:isode)?)?[-_ ]?(\d{1,4})\b/i);
  if (slug) return { season: Number(slug[1]), episode: Number(slug[2]) };
  // "/tv/326/1/6" — the shape this app builds for a provider page.
  const triple = s.match(/\/(?:tv|show|series)\/\d{1,9}\/(\d{1,2})\/(\d{1,3})(?:[/?#]|$)/i);
  if (triple) return { season: Number(triple[1]), episode: Number(triple[2]) };
  return none;
}

/**
 * A card is only accepted when its title contains *every* significant query word, as a whole word. One
 * word was enough once, which accepted "The Shawshank Redemption" and "Red Shoes and the Seven Dwarfs"
 * for "red dwarf".
 */
export function titleMatches(title: string, query: string): boolean {
  const words = (query.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3);
  if (words.length === 0) return true;
  const hay = String(title ?? '').toLowerCase();
  return words.every((w) =>
    new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)').test(hay),
  );
}
