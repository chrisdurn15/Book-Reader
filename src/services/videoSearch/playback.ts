// Turning an episode into something `expo-video` can open.
//
// This is the whole playback path now that the frontside layer is gone: a TMDB episode URL
// (vidlink.pro/tv/<id>/<s>/<e>) carries everything needed — the id and the episode — so the registry in
// `sources.ts` is asked for a stream and nothing is captured, scraped or guessed.
//
// What remains of the old capture: the memory of which CDN hosts have just refused the player, because a
// shared CDN fails the same way twice.

import { resolveByApi } from './resolvers';
import { showIdFromUrl, seasonEpisode } from './streamTarget';
import { resolveViaProxy, usingStreamProxy } from './webProxy';

export type ResolvedStream = {
  url: string;
  headers: Record<string, string> | undefined;
  // The registry id behind the stream, so a refusal by the player can be recorded against it.
  providerId?: string;
  /**
   * Set when the answer is a playlist but the URL does not say so — which is the norm here: vixsrc's playlists have
   * no `.m3u8` extension, and a proxied URL is `/playlist?url=…`, which has no extension at all.
   */
  kind?: 'hls' | 'file';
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

/**
 * Providers whose *stream* the player refused this session — as distinct from the hosts above.
 *
 * This exists because the retry after a refusal used to re-resolve and be handed the same provider again. Measured on
 * `vidlink.pro`: its API answers happily, its CDN answers **429**, and the retry therefore produced an identical
 * failure with no fallback. Naming the provider lets the proxy skip it and ask the other one, which is the entire
 * reason there are two.
 */
const avoidedProviders = new Set<string>();

export function avoidProvider(id: string): void {
  const name = String(id ?? '')
    .trim()
    .toLowerCase();
  if (!name) return;
  avoidedProviders.add(name);
  console.log('[play] not asking ' + name + ' again this session');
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

  // The web build has no way to reach these providers itself — see `webProxy.ts` — so when a proxy is configured it
  // is asked first. It resolves *and* rewrites the URL through itself, because the browser cannot attach the headers
  // the CDN wants. A proxy that is down returns null and this falls through to the ordinary path, so nothing here is
  // a hard dependency.
  if (usingStreamProxy) {
    const proxied = await resolveViaProxy(pageUrl, [...avoidedProviders]);
    if (proxied) {
      const out: ResolvedStream = {
        url: proxied.url,
        headers: undefined,
        providerId: proxied.provider,
        kind: proxied.kind,
      };
      console.log('[play] via the local proxy: ' + proxied.provider + ' (' + proxied.kind + ')');
      resolved.set(pageUrl, out);
      return out;
    }
    console.log('[play] the proxy did not answer; asking the providers directly');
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
