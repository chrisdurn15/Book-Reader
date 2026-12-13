// Browserless resolvers for the two providers that speak the catalogue directly (see SOURCE-TRACE.md).
//
// No WebView, no player, no DOM: two or three plain fetches turn a TMDB id and an episode number into a
// playable URL, with `duration` and `size` in hand — which is the ad-versus-episode check for free, where
// the capture path had to compare E1 with E6 or read an mp4 header. Nothing in here imports Expo, so the
// same code runs in the app and under `node` for verification.

export type ResolvedMedia = {
  url: string;
  headers?: Record<string, string>;
  // Seconds and bytes as the provider reports them. An episode is ~29 minutes; an ad is not.
  durationSeconds?: number;
  sizeBytes?: number;
  provider: string;
  // The registry id behind the provider, so a refusal by the player can be recorded against it.
  providerId?: string;
};

// The public token service: the token is NaCl secretbox over "<tmdbId>" with a key baked into vidlink's
// own bundle. Doing the crypto locally is the eventual goal; asking this service first is what a working
// path costs today, and it is the only third party in the chain.
const VIDLINK_TOKEN = 'https://enc-dec.app/api/enc-vidlink?text=';

// A browser UA: the providers reject a bare fetch UA, and one of them (the token service) is behind
// Cloudflare, which answers an unrecognised client with a challenge rather than JSON.
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

async function getJson(url: string, headers: Record<string, string> = {}, timeoutMs = 12000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function getText(url: string, headers: Record<string, string> = {}, timeoutMs = 12000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'text/html,*/*', ...headers } });
    if (!r.ok) return '';
    return await r.text();
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

// The embed writes its object with quoted keys ('token': '…'), so the key may carry quotes of its own.
function valueOf(html: string, key: string): string {
  const re = new RegExp('[\\s{,]?[\'"]?' + key + '[\'"]?\\s*:\\s*[\'"]([^\'"]+)[\'"]');
  const m = re.exec(html);
  return m ? m[1] : '';
}

// A provider can answer with a scraper artefact where a URL should be ("https://ailok.pe/info/The Matrix…").
// A real media URL has no spaces and ends in a media path.
function looksPlayable(url: string): boolean {
  if (!url || /\s/.test(url)) return false;
  return /\.(mp4|m3u8|mpd|m4v|webm)$/i.test(url.split(/[?#]/)[0]) || /\/(resource|playlist|hls)\//i.test(url);
}

/** VidLink: token, then one API call. Returns the best quality it offers. */
export async function resolveVidLink(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const tokenAnswer = await getJson(VIDLINK_TOKEN + encodeURIComponent(tmdbId));
  const token = typeof tokenAnswer?.result === 'string' ? tokenAnswer.result : '';
  if (!token) return null;
  const path =
    season != null && episode != null
      ? `/api/b/tv/${encodeURIComponent(token)}/${season}/${episode}?multiLang=1`
      : `/api/b/movie/${encodeURIComponent(token)}?multiLang=1`;
  const answer = await getJson('https://vidlink.pro' + path, {
    Referer: 'https://vidlink.pro/',
    Origin: 'https://vidlink.pro',
  });
  const qualities = answer?.stream?.qualities ?? {};
  // Highest number first: these keys are "360", "720", "1080", "2160".
  const order = Object.keys(qualities).sort((a, b) => Number(b) - Number(a));
  for (const name of order) {
    const q = qualities[name];
    const url = String(q?.url ?? '');
    if (!looksPlayable(url)) continue;
    return {
      url,
      headers: { Referer: 'https://vidlink.pro/' },
      durationSeconds: Number(q?.duration) || undefined,
      sizeBytes: Number(q?.size) || undefined,
      provider: 'vidlink.pro',
    };
  }
  return null;
}

/**
 * VixSrc: three plain requests. `/api/tv/<id>/<s>/<e>` states which episode the embed stands for in its
 * own parameters, the embed HTML carries the playlist entries inline, and the result is HLS with
 * subtitles whose token travels in the URL, so the segments need no header at all.
 */
export async function resolveVixSrc(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const apiPath = season != null && episode != null ? `/api/tv/${tmdbId}/${season}/${episode}` : `/api/movie/${tmdbId}`;
  const answer = await getJson('https://vixsrc.to' + apiPath, {
    Referer: 'https://vixsrc.to/',
    Origin: 'https://vixsrc.to',
  });
  const src = typeof answer?.src === 'string' ? answer.src : '';
  if (!src) return null;
  const embed = src.startsWith('http') ? src : 'https://vixsrc.to' + src;
  const html = await getText(embed, { Referer: 'https://vixsrc.to' + apiPath });
  if (!html) return null;

  // window.streams = [{name:"Server1", url:"https://vixsrc.to/playlist/707542?cf=1"}, …]
  const streamMatch = /window\.streams\s*=\s*(\[[\s\S]*?\]);/.exec(html);
  let playlist = '';
  if (streamMatch) {
    try {
      const streams: { name?: string; url?: string }[] = JSON.parse(streamMatch[1]);
      playlist = String(streams.find((s) => s.url)?.url ?? '');
    } catch {
      // Fall through to the master playlist below.
    }
  }
  if (!playlist) {
    const urlMatch = /masterPlaylist[^]*?url:\s*'([^']+)'/.exec(html);
    if (urlMatch) playlist = urlMatch[1];
  }
  if (!playlist) return null;
  // The playlist request wants the token that the embed carries in its params; without it the master
  // answers 403 and nothing plays. Segments inherit it from the playlist, so no header is needed.
  const token = valueOf(html, 'token');
  const expires = valueOf(html, 'expires');
  const withToken =
    token && !/[?&]token=/i.test(playlist)
      ? playlist + (playlist.includes('?') ? '&' : '?') + 'token=' + token + (expires ? '&expires=' + expires : '')
      : playlist;
  return { url: withToken, provider: 'vixsrc.to' };
}

/**
 * The episode, from the providers that need no browser, in the order the registry's health chooses
 * (`sources.ts`). VidLink first for shows — it reports a duration, so a wrong answer is visibly wrong —
 * then VixSrc, whose catalogue is shared with the anime/series family. The measured split is VidLink
 * 8/13 and VixSrc 11/13 with a 13/13 union.
 */
export async function resolveByApi(
  tmdbId: string,
  season: number | null,
  episode: number | null,
  avoid: Set<string> = new Set(),
  options: { preferFile?: boolean } = {},
): Promise<ResolvedMedia | null> {
  // Imported lazily: sources.ts imports this module for the protocol functions.
  const { resolveEpisode } = await import('./sources');
  return resolveEpisode(tmdbId, season, episode, avoid, options);
}
