// Turning an episode into something `expo-video` can open.
//
// This is the whole playback path now that the frontside layer is gone: a TMDB episode URL
// (vidlink.pro/tv/<id>/<s>/<e>) carries everything needed — the id and the episode — so the registry in
// `sources.ts` is asked for a stream and nothing is captured, scraped or guessed.
//
// What remains of the old capture: the memory of which CDN hosts have just refused the player, because a
// shared CDN fails the same way twice.

import { parseMovieBoxUrl, isMovieBoxUrl, movieBoxPlay } from './moviebox';
import { resolveByApi } from './resolvers';
import { showIdFromUrl, seasonEpisode } from './streamTarget';

export type ResolvedStream = {
  url: string;
  headers: Record<string, string> | undefined;
  // The registry id behind the stream, so a refusal by the player can be recorded against it.
  providerId?: string;
};

// Stream hosts this app's own player has been refused by. Skipped when a stream is read again, because a
// CDN that answered 429 to one request answers the same to the next.
const avoidedHosts = new Set<string>();

export function avoidStreamHost(host: string): void {
  if (!host) return;
  avoidedHosts.add(host.toLowerCase());
  if (avoidedHosts.size > 8) {
    const first = avoidedHosts.values().next().value;
    if (first) avoidedHosts.delete(first);
  }
  console.log('[play] not asking ' + host + ' again this session');
}

const resolved = new Map<string, ResolvedStream>();

/** Forgets a stream so the next attempt resolves it again instead of handing back the refused URL. */
export function forgetStream(pageUrl: string): void {
  resolved.delete(pageUrl);
}

/**
 * The stream for one episode page, asking for something that can be saved as a file.
 *
 * A download is a different question from playback: the best player answer is often an HLS playlist, and a
 * playlist is a list of segments rather than a video, so the providers that answer with one are skipped here
 * in favour of a direct file. Returns null when nobody offers one, which the caller reports honestly.
 */
export async function resolveDownloadStream(pageUrl: string): Promise<ResolvedStream | null> {
  if (isMovieBoxUrl(pageUrl)) return null;
  const id = showIdFromUrl(pageUrl);
  const se = seasonEpisode(pageUrl);
  if (!id) return null;
  const media = await resolveByApi(id, se.season, se.episode, avoidedHosts, { preferFile: true }).catch(() => null);
  if (!media) return null;
  console.log('[play] downloading from ' + media.provider + ' for tmdb ' + id);
  return { url: media.url, headers: media.headers, providerId: media.providerId };
}

/**
 * The stream for one episode page. Returns null when no provider answers, which the caller reports rather
 * than opening a website.
 */
export async function resolveStream(pageUrl: string): Promise<ResolvedStream | null> {
  const cached = resolved.get(pageUrl);
  if (cached) {
    console.log('[play] reusing ' + cached.url);
    return cached;
  }

  // The catalogue's own play page: its API answers, though every hakunaymatata edge refuses the URL itself,
  // so the resolvers that share the catalogue from another CDN are tried first when the id is known.
  if (isMovieBoxUrl(pageUrl)) {
    const parts = parseMovieBoxUrl(pageUrl);
    const carried = /[?&]tmdb=(\d+)/i.exec(pageUrl);
    const tmdbId = carried ? carried[1] : '';
    if (parts && tmdbId) {
      const api = await resolveByApi(tmdbId, parts.season, parts.episode, avoidedHosts).catch(() => null);
      if (api) {
        const out: ResolvedStream = { url: api.url, headers: api.headers, providerId: api.providerId };
        console.log('[play] ' + api.provider + ' for tmdb ' + tmdbId);
        resolved.set(pageUrl, out);
        return out;
      }
    }
    if (parts) {
      const stream = await movieBoxPlay(parts.subjectId, parts.detailPath, parts.season, parts.episode).catch(() => null);
      if (stream) {
        const out: ResolvedStream = { url: stream.url, headers: { Referer: 'https://movieboxhd.net/' } };
        console.log('[play] catalogue stream for S' + parts.season + ' E' + parts.episode);
        resolved.set(pageUrl, out);
        return out;
      }
    }
    return null;
  }

  // The ordinary case: an episode URL that carries its own id and episode number.
  const id = showIdFromUrl(pageUrl);
  const se = seasonEpisode(pageUrl);
  if (!id) {
    console.log('[play] no TMDB id in ' + pageUrl);
    return null;
  }
  const api = await resolveByApi(id, se.season, se.episode, avoidedHosts).catch(() => null);
  if (!api) {
    console.log('[play] no provider answered for tmdb ' + id);
    return null;
  }
  const out: ResolvedStream = { url: api.url, headers: api.headers, providerId: api.providerId };
  console.log(
    '[play] ' +
      api.provider +
      ' for tmdb ' +
      id +
      (se.season != null ? ' S' + se.season + ' E' + se.episode : '') +
      (api.durationSeconds ? ' (' + Math.round(api.durationSeconds / 60) + ' min)' : ''),
  );
  resolved.set(pageUrl, out);
  return out;
}
