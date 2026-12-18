// Browserless resolvers for the providers that speak a catalogue directly (see SOURCE-TRACE.md and the
// Tier 1 research: VidPrime, VidBolt, Rivestream, Movy and the PlavioHD Stremio add-on).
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
// ---------------------------------------------------------------------------------------------
// Tier 1 sources (the research in probe-s1..s4, 2026-12-18). Every provider here is a catalogue of its
// own, reached over plain HTTP: no WebView, no capture, no browser token beyond one page's HTML.
//
// Each returns `headers` when its CDN insists on a Referer. The player passes them on natively; the
// web build goes through the local proxy, which sets them server-side.

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

type Attempt<T> = (item: T) => Promise<ResolvedMedia | null>;

/** Race the attempts and take the first that answers; a dead lane costs nothing when another answers. */
async function firstAnswer<T>(items: T[], attempt: Attempt<T>): Promise<ResolvedMedia | null> {
  return await new Promise((resolve) => {
    let left = items.length;
    let settled = false;
    if (left === 0) return resolve(null);
    for (const item of items) {
      attempt(item)
        .then((answer) => {
          if (answer && !settled) {
            settled = true;
            resolve(answer);
          }
          left -= 1;
          if (left === 0 && !settled) resolve(null);
        })
        .catch(() => {
          left -= 1;
          if (left === 0 && !settled) resolve(null);
        });
    }
  });
}

// --- VidPrime (vidprime.top, also reached through vidsrc.pm) -----------------------------------

const VIDPRIME_KEY = 'f3b72e73c80c9a996574379798703796a1936efa3516a7105cb0e43048b46b5a';
// h5kq Titan, x9pv Helix, p9fx Prime, w7dn Orion, b4tz Nova, c7hw Atlas, d2lx Lyra, vjej Zenith.
const VIDPRIME_TV = ['w7dn', 'h5kq', 'x9pv', 'p9fx'];
const VIDPRIME_MOVIE = ['h5kq', 'w7dn', 'p9fx', 'x9pv'];

export async function resolveVidPrime(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const isTv = season != null && episode != null;
  const path = isTv ? 'tv/' + tmdbId + '/' + season + '/' + episode : 'movie/' + tmdbId;
  const headers = {
    'x-player-key': VIDPRIME_KEY,
    Referer: 'https://vidprime.top/' + path,
    Accept: 'application/json',
    'User-Agent': CHROME_UA,
  };
  const codes = isTv ? VIDPRIME_TV : VIDPRIME_MOVIE;
  const ask = async (code: string): Promise<ResolvedMedia | null> => {
    const answer = await getJson('https://vidprime.top/api/vidora/v1/' + path + '?source=' + code, headers, 8000);
    const sources: { url?: string }[] = Array.isArray(answer?.sources) ? answer.sources : [];
    const hit = sources.find((s) => /^https?:\/\//i.test(String(s?.url ?? '')));
    if (!hit) return null;
    return { url: String(hit.url), headers: { Referer: 'https://vidprime.top/' }, provider: 'vidprime.top' };
  };
  return (await firstAnswer(codes.slice(0, 2), ask)) ?? (await firstAnswer(codes.slice(2), ask));
}

// --- VidBolt (vidbolt.pro) ---------------------------------------------------------------------

export async function resolveVidBolt(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const isTv = season != null && episode != null;
  const embed = isTv
    ? 'https://vidbolt.pro/embed/tv/' + tmdbId + '/' + season + '/' + episode
    : 'https://vidbolt.pro/embed/movie/' + tmdbId;
  const html = await getText(embed, { 'User-Agent': CHROME_UA }, 8000);
  if (!html) return null;
  const token = (/window\.__vbTok\s*=\s*["']([^"']+)["']/.exec(html) ?? [])[1] ?? '';
  if (!token) return null;
  const query = isTv
    ? 'type=tv&id=' + tmdbId + '&season=' + season + '&episode=' + episode
    : 'type=movie&id=' + tmdbId;

  // The API names one server per answer; `exclude` asks it for a different one. Two steps is enough in
  // practice, and every extra step is another request the person waits for.
  let exclude = '';
  for (let step = 0; step < 3; step++) {
    const answer = await getJson(
      'https://vidbolt.pro/api/resolve?' + query + (exclude ? '&exclude=' + encodeURIComponent(exclude) : ''),
      {
        'x-vb-token': token,
        Referer: embed,
        Accept: 'application/json',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin',
        'User-Agent': CHROME_UA,
      },
      8000,
    );
    const stream = answer?.stream;
    const sources: { url?: string; kind?: string }[] = Array.isArray(stream?.sources) ? stream.sources : [];
    const playable = sources.filter((s) => looksPlayable(String(s?.url ?? '')));
    if (playable.length > 0) {
      const pick = playable.find((s) => String(s?.kind ?? '').toLowerCase() === 'hls') ?? playable[0];
      return {
        url: String(pick.url),
        headers: { Referer: 'https://vidbolt.pro/' },
        provider: 'vidbolt.pro',
      };
    }
    const server = String(stream?.server ?? '');
    if (!server || exclude.split(',').includes(server)) break;
    exclude = exclude ? exclude + ',' + server : server;
  }
  return null;
}

// --- Rivestream (scrapper.rivestream.app) ------------------------------------------------------

// Fast lanes measured 2026-12-18 (Breaking Bad S1E1): primevids 0.1 s, faye 0.4 s, primetime 0.2 s,
// asiacloud 0.5 s, kaizo 0.6 s, citadel 1.8 s. Slow or silent lanes stay at the back.
const RIVESTREAM_ORDER = [
  'primevids',
  'faye',
  'primetime',
  'asiacloud',
  'kaizo',
  'citadel',
  'astron',
  'ionis',
  'lumen',
  'nomis',
  'rift',
  'valiant',
  'sentinel',
  'mirage',
  'pulse',
  'apogee',
  'vanguard',
  'oberon',
  'electra',
  'fortress',
  'kismet',
  'apollo',
];

let rivestreamLanes: { at: number; names: string[] } | null = null;

async function rivestreamProviders(): Promise<string[]> {
  const now = Date.now();
  if (rivestreamLanes && now - rivestreamLanes.at < 10 * 60 * 1000) return rivestreamLanes.names;
  const answer = await getJson('https://scrapper.rivestream.app/api/providers', {
    Referer: 'https://www.rivestream.app/',
    Accept: 'application/json',
    'User-Agent': CHROME_UA,
  }, 6000);
  const names: string[] = Array.isArray(answer?.data)
    ? answer.data.filter((n: unknown): n is string => typeof n === 'string')
    : [];
  if (names.length > 0) {
    rivestreamLanes = { at: now, names };
    return names;
  }
  return RIVESTREAM_ORDER;
}

/**
 * Many Rivestream sources are wrappers — `cors.corsflix.net/m3u8?url=…&headers={…}` — around the real
 * stream. Unwrap to the target and keep the Referer/Origin/UA it declared. The wrapper also resets or
 * hangs while the target answers, so unwrapping is a speed win as well as a correctness one.
 */
function unwrapStream(raw: string): { url: string; headers: Record<string, string> } | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const wrapped = host === 'cors.corsflix.net' || host === 'proxy.valhallastream.com';
  if (!wrapped || !/^\/(m3u8|stream)/i.test(parsed.pathname)) return { url: raw, headers: {} };
  const inner = parsed.searchParams.get('url');
  if (!inner) return null;
  const headers: Record<string, string> = {};
  const declared = parsed.searchParams.get('headers');
  if (declared) {
    try {
      const obj = JSON.parse(declared) as Record<string, unknown>;
      for (const key of ['Referer', 'Origin', 'User-Agent']) {
        const value = obj?.[key];
        if (typeof value === 'string' && value.length < 300 && !/[\r\n]/.test(value)) headers[key] = value;
      }
    } catch {
      // no headers: the target may still answer
    }
  }
  return { url: inner, headers };
}

export async function resolveRivestream(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const isTv = season != null && episode != null;
  const listed = await rivestreamProviders();
  const ordered = [
    ...RIVESTREAM_ORDER.filter((n) => listed.includes(n)),
    ...listed.filter((n) => !RIVESTREAM_ORDER.includes(n)),
  ];
  const ask = async (lane: string): Promise<ResolvedMedia | null> => {
    const cb = lane === 'primevids' || lane === 'citadel' ? '&cb=' + Math.floor(Date.now() / 3e6) : '';
    const q =
      'provider=' + encodeURIComponent(lane) + '&id=' + tmdbId +
      (isTv ? '&season=' + season + '&episode=' + episode : '') + cb;
    const answer = await getJson('https://scrapper.rivestream.app/api/provider?' + q, {
      Referer: 'https://www.rivestream.app/',
      Accept: 'application/json',
      'User-Agent': CHROME_UA,
    }, 6000);
    const sources: { url?: string }[] = Array.isArray(answer?.data?.sources) ? answer.data.sources : [];
    for (const source of sources) {
      const raw = String(source?.url ?? '');
      if (!/^https?:\/\//i.test(raw)) continue;
      // faye served `edge2.framextv.app/bumper.m3u8`: an advert, not the episode.
      if (/bumper/i.test(raw)) continue;
      const unwrapped = unwrapStream(raw);
      if (unwrapped && looksPlayable(unwrapped.url)) {
        return { url: unwrapped.url, headers: unwrapped.headers, provider: 'rivestream' };
      }
    }
    return null;
  };
  // Batches of three, not all twenty-three: a silent lane should cost one round trip, not a stall.
  for (let i = 0; i < ordered.length && i < 12; i += 3) {
    const hit = await firstAnswer(ordered.slice(i, i + 3), ask);
    if (hit) return hit;
  }
  return null;
}

// --- Movy (api.wecollege.net) — STREAMCRYPTO enc=2 ----------------------------------------------

const MVM_GOLDEN = 0x9e3779b9;
const MVM_SBOX_SIZE = 61;

function mvmFmix(value: number): number {
  let h = value >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mvmRotl(x: number, amount: number): number {
  const n = x >>> 0;
  const by = amount & 31;
  if (by === 0) return n;
  return ((n << by) | (n >>> (32 - by))) >>> 0;
}

function mvmKeyedFnv(value: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h = Math.imul(h ^ value.charCodeAt(i), 0x1000193) >>> 0;
  }
  return mvmFmix(h);
}

type MovyKeystream = { sbox: Map<number, number>; acc: number };

function mvmInit(seed: string, mediaId: number): MovyKeystream {
  const sbox = new Map<number, number>();
  let n = mvmFmix(mvmKeyedFnv(seed) ^ mvmFmix((mediaId ^ MVM_GOLDEN) >>> 0)) >>> 0;
  for (let i = 0; i < 8; i++) {
    const slot = n % MVM_SBOX_SIZE;
    n = mvmRotl((n + MVM_GOLDEN) >>> 0, 7 + (7 & i));
    sbox.set(slot, (n ^ mvmFmix(n)) >>> 0);
    n = mvmFmix((n + slot) >>> 0);
  }
  return { sbox, acc: mvmFmix((0xa5a5a5a5 ^ n) >>> 0) };
}

function mvmNext(ks: MovyKeystream, counter: number): number {
  const slot = ks.acc % MVM_SBOX_SIZE;
  const inTable = ks.sbox.has(slot) ? -1 : 0;
  const r = (ks.sbox.get(slot) ?? 0) >>> 0;
  const c = (Math.imul(MVM_GOLDEN, counter + 1) & 0xffffffff) >>> 0;
  const mixed = (r ^ c) >>> 0;
  const b = ((ks.acc ^ mixed) | (ks.acc & mixed & inTable)) >>> 0;
  const x =
    (mvmRotl((b + ks.acc) >>> 0, 31 & slot) ^ mvmRotl(ks.acc, 31 & (slot * 7))) >>> 0;
  const nxt = mvmFmix((x + MVM_GOLDEN) >>> 0);
  ks.sbox.set(slot, nxt);
  ks.acc = nxt;
  return nxt;
}

function base64UrlBytes(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = text.trim().replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i++) {
    const value = alphabet.indexOf(clean[i]);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >>> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

function utf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if (b0 < 0xe0) {
      const b1 = bytes[i++] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if (b0 < 0xf0) {
      const b1 = bytes[i++] ?? 0;
      const b2 = bytes[i++] ?? 0;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else {
      const b1 = bytes[i++] ?? 0;
      const b2 = bytes[i++] ?? 0;
      const b3 = bytes[i++] ?? 0;
      let cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return out;
}

/** Decrypt one STREAMCRYPTO body: base64url ciphertext XOR keystream, with the `mvm1` magic. */
export function movyDecrypt(text: string, seed: string, mediaId: number): string {
  const cipher = base64UrlBytes(text);
  if (cipher.length < 4) throw new Error('movy: short ciphertext');
  const ks = mvmInit(seed, mediaId);
  const plain = new Uint8Array(cipher.length);
  let counter = 0;
  let pos = 0;
  while (pos < cipher.length) {
    const word = mvmNext(ks, counter++);
    for (let k = 0; k < 4 && pos < cipher.length; k++) {
      plain[pos] = cipher[pos] ^ ((word >>> (8 * k)) & 0xff);
      pos += 1;
    }
  }
  if (plain[0] !== 0x6d || plain[1] !== 0x76 || plain[2] !== 0x6d || plain[3] !== 0x31) {
    throw new Error('movy: bad magic');
  }
  return utf8Decode(plain.subarray(4));
}

const MOVY_HEADERS: Record<string, string> = {
  'User-Agent': CHROME_UA,
  Accept: '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  Referer: 'https://www.movy.sx/',
  Origin: 'https://www.movy.sx',
};

// Measured 2026-12-18: miami, boise, chicago, nashville, seattle answer in under a second. berlin is an
// MP4 lane and goes last; austin/delhi are often dead upstream and are not asked.
const MOVY_LANES = [
  'miami',
  'boise',
  'chicago',
  'nashville',
  'seattle',
  'portland',
  'phoenix',
  'cancun',
  'munich',
  'paris',
  'vegas',
  'reno',
  'oakland',
  'berlin',
];

type TmdbMeta = { at: number; title: string; year: string; imdb: string };
const tmdbMetaCache = new Map<string, TmdbMeta>();

/** Title, year and IMDb id for the Movy lanes; one mirror call per title per session. */
async function tmdbMeta(tmdbId: string, isTv: boolean): Promise<TmdbMeta | null> {
  const key = (isTv ? 'tv:' : 'movie:') + tmdbId;
  const hit = tmdbMetaCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 60 * 60 * 1000) return hit;
  const answer = await getJson(
    'https://db.wecollege.net/3/' + (isTv ? 'tv' : 'movie') + '/' + tmdbId +
      '?language=en&append_to_response=external_ids',
    { Accept: 'application/json' },
    8000,
  );
  const title = String(answer?.title ?? answer?.name ?? '').trim();
  if (!title) return null;
  const date = String(answer?.release_date ?? answer?.first_air_date ?? '');
  const entry: TmdbMeta = {
    at: Date.now(),
    title,
    year: (date.match(/\b(19|20)\d{2}\b/) ?? [''])[0],
    imdb: String(answer?.external_ids?.imdb_id ?? answer?.imdb_id ?? ''),
  };
  tmdbMetaCache.set(key, entry);
  return entry;
}

async function fetchTextStatus(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal, headers });
    return { status: r.status, text: await r.text() };
  } catch {
    return { status: 0, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

function isPlayableUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) && !/\s/.test(url);
}

function betterQuality(a: string, b: string): boolean {
  return (parseInt(a, 10) || 0) > (parseInt(b, 10) || 0);
}

export async function resolveMovy(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const isTv = season != null && episode != null;
  const meta = await tmdbMeta(tmdbId, isTv);
  if (!meta) return null;

  const seedAnswer = await getJson('https://api.wecollege.net/seed?mediaId=' + tmdbId, MOVY_HEADERS, 8000);
  let seed = typeof seedAnswer?.seed === 'string' ? seedAnswer.seed : '';
  if (!seed) return null;

  const mediaId = Number(tmdbId);
  const laneQuery = (lane: string, withSeed: string): string => {
    const parts = [
      'title=' + encodeURIComponent(meta.title),
      'mediaType=' + (isTv ? 'tv' : 'movie'),
      'year=' + encodeURIComponent(meta.year),
      'totalSeasons=1',
      'seasonId=' + (isTv ? season : 1),
      'episodeId=' + (isTv ? episode : 1),
      'tmdbId=' + tmdbId,
      'imdbId=' + encodeURIComponent(meta.imdb),
      'enc=2',
      'seed=' + encodeURIComponent(withSeed),
    ];
    return 'https://api.wecollege.net/' + lane + '/sources?' + parts.join('&');
  };

  const streamHeaders: Record<string, string> = {
    Referer: 'https://www.movy.sx/',
    Origin: 'https://www.movy.sx',
    'User-Agent': CHROME_UA,
  };

  const ask = async (lane: string): Promise<ResolvedMedia | null> => {
    let answer = await fetchTextStatus(laneQuery(lane, seed), MOVY_HEADERS, 7000);
    // A 401 means the 30-second seed went stale between two lanes; one fresh seed and one retry is all it needs.
    if (answer.status === 401) {
      const fresh = await getJson('https://api.wecollege.net/seed?mediaId=' + tmdbId, MOVY_HEADERS, 8000);
      const next = typeof fresh?.seed === 'string' ? fresh.seed : '';
      if (!next) return null;
      seed = next;
      answer = await fetchTextStatus(laneQuery(lane, seed), MOVY_HEADERS, 7000);
    }
    if (answer.status !== 200 || !answer.text.trim()) return null;
    let data: { sources?: { url?: string; quality?: string }[]; playlist?: string };
    try {
      data = JSON.parse(movyDecrypt(answer.text, seed, mediaId)) as typeof data;
    } catch {
      return null;
    }
    const candidates = (Array.isArray(data.sources) ? data.sources : []).filter((s) =>
      isPlayableUrl(String(s?.url ?? '')),
    );
    const master = typeof data.playlist === 'string' && isPlayableUrl(data.playlist) ? data.playlist : '';
    if (master) return { url: master, headers: streamHeaders, provider: 'movy' };
    if (candidates.length === 0) return null;
    let best = candidates[0];
    for (const c of candidates) {
      if (betterQuality(String(c?.quality ?? ''), String(best?.quality ?? ''))) best = c;
    }
    return { url: String(best.url), headers: streamHeaders, provider: 'movy' };
  };

  for (let i = 0; i < MOVY_LANES.length; i += 3) {
    const hit = await firstAnswer(MOVY_LANES.slice(i, i + 3), ask);
    if (hit) return hit;
  }
  return null;
}

// --- PlavioHD (hd.plavio.site) — a Stremio addon, TMDB- and IMDb-keyed --------------------------

/**
 * The one Tier 1 source that is a different protocol: a Stremio add-on answers `/stream/<type>/<id>.json`
 * with a list of `{url, name, behaviorHints}`. Movies take `tmdb:<id>`; series are indexed by IMDb id, so
 * the add-on's own meta endpoint supplies it. Measured 18–27 s, which is why it sits last in the registry.
 */
export async function resolvePlavio(
  tmdbId: string,
  season: number | null,
  episode: number | null,
): Promise<ResolvedMedia | null> {
  if (!/^\d+$/.test(tmdbId)) return null;
  const isTv = season != null && episode != null;
  let id = 'tmdb:' + tmdbId;
  if (isTv) {
    const meta = await getJson('https://meta.plavio.site/meta/series/tmdb:' + tmdbId + '.json', {
      Accept: 'application/json',
      'User-Agent': CHROME_UA,
    }, 15000);
    const imdb = String(meta?.meta?.id ?? '');
    if (!/^tt\d+$/.test(imdb)) return null;
    id = imdb + ':' + season + ':' + episode;
  }
  const answer = await getJson(
    'https://hd.plavio.site/stream/' + (isTv ? 'series' : 'movie') + '/' + encodeURIComponent(id) + '.json',
    { Accept: 'application/json', 'User-Agent': CHROME_UA },
    25000,
  );
  const streams: { url?: string; behaviorHints?: { proxyHeaders?: { request?: Record<string, unknown> } } }[] =
    Array.isArray(answer?.streams) ? answer.streams : [];
  for (const stream of streams) {
    const url = String(stream?.url ?? '');
    if (!/^https?:\/\//i.test(url)) continue;
    const headers: Record<string, string> = {};
    const declared = stream?.behaviorHints?.proxyHeaders?.request;
    if (declared && typeof declared === 'object') {
      for (const [key, value] of Object.entries(declared)) {
        if (typeof value === 'string' && value.length < 300 && !/[\r\n]/.test(value)) headers[key] = value;
      }
    }
    return { url, headers, provider: 'plaviohd' };
  }
  return null;
}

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
