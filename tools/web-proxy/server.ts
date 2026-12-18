// A local proxy that makes the web build able to stream. Its own directory, no dependencies, nothing the app
// imports — the app talks to it over HTTP only when it is explicitly pointed here.
//
// WHY THIS EXISTS
//
// Measured with `curl`, not assumed: the providers that turn an episode into a stream answer their JSON APIs with
// **no `Access-Control-Allow-Origin` header at all** (`vidlink.pro`, `vixsrc.to`), and the CDNs they point at want a
// `Referer`, which is a header a browser is forbidden from setting. So a page is *required* by the same-origin
// policy to refuse the read, and there is no client-side fix — the only fixes are a proxy or disabling the
// browser's security, and disabling it would break everything else in the app.
//
// WHAT IT DOES
//
//   GET /health                      → { ok, providers }
//   GET /resolve?page=<episode page> → the stream, with the provider's own headers applied server-side
//   GET /playlist?url=…&ref=…        → an HLS playlist with every URL rewritten through /media
//   GET /media?url=…&ref=…           → the bytes, with Referer and Range passed through
//
// It deliberately reuses the app's own resolver (`src/services/videoSearch/resolvers.ts`) instead of a copy, so the
// two can never disagree about how a provider is read. That file imports nothing, which is what makes it loadable
// here — see the note at the top of it.

import { createServer } from 'node:http';
import { Readable } from 'node:stream';

import {
  resolveMovy,
  resolvePlavio,
  resolveRivestream,
  resolveVidBolt,
  resolveVidLink,
  resolveVidPrime,
  resolveVixSrc,
} from '../../src/services/videoSearch/resolvers.ts';

const PORT = Number(process.env.PORT ?? 8090);

/**
 * A browser User-Agent on every upstream request.
 *
 * Not cosmetic: these CDNs answer a bare Node client with 429 or a challenge page, and the difference between 429 and
 * 200 for the same URL is the one thing that decides whether an episode plays in the browser at all.
 */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HOST = process.env.HOST ?? '127.0.0.1';

/**
 * The providers, in the registry's order (fastest first). Kept in step with `sources.ts` by hand: that module
 * imports the app's whole registry with extensionless specifiers, which this Node process cannot load.
 */
const PROVIDERS: { id: string; name: string; resolve: (id: string, s: number | null, e: number | null) => Promise<{ url: string; headers?: Record<string, string> } | null> }[] = [
  { id: 'vixsrc', name: 'vixsrc.to', resolve: resolveVixSrc },
  { id: 'vidlink', name: 'vidlink.pro', resolve: resolveVidLink },
  { id: 'vidprime', name: 'vidprime.top', resolve: resolveVidPrime },
  { id: 'rivestream', name: 'rivestream', resolve: resolveRivestream },
  { id: 'vidbolt', name: 'vidbolt.pro', resolve: resolveVidBolt },
  { id: 'movy', name: 'movy', resolve: resolveMovy },
  { id: 'plavio', name: 'plaviohd', resolve: resolvePlavio },
];

/** Headers a provider declared, carried as an `h` query parameter so a browser's CDN requests get them. */
function headersFrom(url) {
  const raw = url.searchParams.get('h');
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    const out = {};
    for (const key of ['Referer', 'Origin', 'User-Agent']) {
      const value = parsed && parsed[key];
      if (typeof value === 'string' && value.length < 300 && !/[\r\n]/.test(value)) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type');
}

function sendJson(res, status, body) {
  setCors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * A URL that names a playlist rather than one file.
 *
 * Deliberately the same rule as `isPlaylist` in `src/services/videoSearch/sources.ts` — path before any query, then
 * `.m3u8`/`.m3u` or a `/playlist/` segment. It cannot be imported (that module pulls in the app's whole registry), so
 * it is copied, and this note is why the two must be changed together.
 *
 * It matters more than it looks. vixsrc serves **nested variant playlists with no `.m3u8` extension**
 * (`/playlist/629736?type=video&rendition=720p`). Judged by extension alone those look like media, get handed to the
 * byte-streaming route instead of the rewriting one, and their own segment URLs then point at the CDN unproxied — so
 * the picture fails one level below where the mistake appears to be.
 */
function isPlaylistUrl(url: string): boolean {
  const path = String(url ?? '').split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.m3u8') || path.endsWith('.m3u') || /\/playlist\//.test(path)) return true;
  // A wrapper (`layoutofnon.lol/proxy?url=…m3u8`) has no telling extension of its own: the answer is the
  // target's. Mistaking it for a file sends an HLS list to the browser unrewritten, which never plays.
  try {
    const inner = new URL(url).searchParams.get('url');
    if (inner) {
      const innerPath = inner.split(/[?#]/)[0].toLowerCase();
      if (innerPath.endsWith('.m3u8') || innerPath.endsWith('.m3u') || /\/playlist\//.test(innerPath)) return true;
    }
  } catch {
    // not a URL
  }
  return false;
}

/**
 * `page` is the app's own intent URL — `vidlink.pro/tv/<id>/<s>/<e>` or `…/movie/<id>`. Parsed here rather than
 * imported from `streamTarget.ts`, because that module is part of the app's Metro graph.
 */
function parsePage(page) {
  const episode = /tv\/(\d+)\/(\d+)\/(\d+)/.exec(page);
  if (episode) return { tmdbId: episode[1], season: Number(episode[2]), episode: Number(episode[3]) };
  const film = /movie\/(\d+)/.exec(page);
  if (film) return { tmdbId: film[1], season: null, episode: null };
  return null;
}

function originOf(req) {
  // A host header rather than a constant, so the same proxy works when the page is opened from another machine.
  return 'http://' + (req.headers.host ?? '127.0.0.1:' + PORT);
}

/** For logs: the CDN that answered, not the whole signed URL. */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return 'an unknown host';
  }
}

async function handleResolve(req, res, url) {
  const page = url.searchParams.get('page') ?? '';
  const parsed = parsePage(page);
  if (!parsed) return sendJson(res, 400, { error: 'no tmdb id in ' + page });

  // `avoid` lets the app's one retry mean something. Measured: `vidlink.pro` answers for an episode but its CDN
  // (`bcdn4.hakunaymatata.com`) replies **429 Too Many Requests**, and retrying the same resolve simply gets the same
  // provider and the same 429. Skipping it on the retry is what lets the other provider answer — which is the whole
  // point of having two.
  const avoid = new Set(
    String(url.searchParams.get('avoid') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  // The whole registry, in order. `avoid` names providers the player just refused, by id or by name, so the
  // retry asks a different one instead of being handed the same failure twice.
  let media = null;
  let provider = '';
  for (const entry of PROVIDERS) {
    if (avoid.has(entry.id) || avoid.has(entry.name)) continue;
    media = await entry.resolve(parsed.tmdbId, parsed.season, parsed.episode).catch(() => null);
    if (media) {
      provider = media.provider ?? entry.name;
      break;
    }
  }
  if (!media) return sendJson(res, 404, { error: 'no provider answered' });

  // Anything the provider's CDN wants (Referer, Origin, UA) rides along to /media and /playlist, because a
  // browser can set none of them itself.
  const headers = media.headers ?? (provider ? { Referer: 'https://' + provider + '/' } : {});
  const kind = isPlaylistUrl(media.url) ? 'hls' : 'file';
  const local =
    originOf(req) +
    (kind === 'hls' ? '/playlist' : '/media') +
    '?url=' +
    encodeURIComponent(media.url) +
    '&h=' +
    encodeURIComponent(JSON.stringify(headers));

  console.log('[proxy] ' + provider + ' -> ' + kind + ' for tmdb ' + parsed.tmdbId);
  return sendJson(res, 200, {
    url: local,
    kind,
    provider,
    durationSeconds: media.durationSeconds,
    sizeBytes: media.sizeBytes,
  });
}

async function handleMedia(req, res, url) {
  const target = url.searchParams.get('url');
  const ref = url.searchParams.get('ref') ?? '';
  if (!target) return sendJson(res, 400, { error: 'no url' });

  const headers: Record<string, string> = { 'User-Agent': BROWSER_UA, ...headersFrom(url) };
  if (ref && !headers.Referer) headers.Referer = ref;
  if (req.headers.range) headers.Range = req.headers.range;

  let upstream;
  try {
    upstream = await fetch(target, { headers });
    // A 429 is a rate limit, not a refusal: these edges count requests per second and one impatient retry after a
    // pause is usually enough. Measured against `bcdn4.hakunaymatata.com`, which answers 429 to a burst and then
    // serves the same URL happily. Without this the browser sees a failure it cannot distinguish from a dead link.
    if (upstream.status === 429) {
      console.log('[proxy] media rate-limited, retrying once: ' + hostOf(target));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      upstream = await fetch(target, { headers });
    }
  } catch (e) {
    return sendJson(res, 502, { error: 'upstream failed: ' + String(e && e.message) });
  }
  if (!upstream.ok && upstream.status !== 206) {
    // Named in the terminal, because the browser cannot say it: a <video> only ever reports "Failed to open media",
    // whatever the CDN actually answered. This line is the difference between guessing and knowing.
    console.log('[proxy] media refused: ' + upstream.status + ' from ' + hostOf(target));
    return sendJson(res, upstream.status, { error: 'upstream said ' + upstream.status });
  }

  setCors(res);
  const out = {
    'Content-Type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    // Seeking in a <video> is Range requests. Passing them through is the whole difference between a video you can
    // scrub and one you can only watch from the start.
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  for (const key of ['content-length', 'content-range']) {
    const value = upstream.headers.get(key);
    if (value) out[key.replace(/(^|-)([a-z])/g, (_, dash, ch) => dash + ch.toUpperCase())] = value;
  }
  res.writeHead(upstream.status, out);
  if (!upstream.body) return res.end();
  Readable.fromWeb(upstream.body).pipe(res);
}

async function handlePlaylist(req, res, url) {
  const target = url.searchParams.get('url');
  const ref = url.searchParams.get('ref') ?? '';
  if (!target) return sendJson(res, 400, { error: 'no url' });
  const declared = headersFrom(url);
  if (ref && !declared.Referer) declared.Referer = ref;
  const rawH = url.searchParams.get('h');
  const keepH = rawH ? '&h=' + encodeURIComponent(rawH) : '';

  let text;
  try {
    const upstream = await fetch(target, { headers: { 'User-Agent': BROWSER_UA, ...declared } });
    if (!upstream.ok) return sendJson(res, upstream.status, { error: 'upstream said ' + upstream.status });
    text = await upstream.text();
  } catch (e) {
    return sendJson(res, 502, { error: 'upstream failed: ' + String(e && e.message) });
  }

  const origin = originOf(req);
  // Every URL in a playlist is relative to the playlist, so absolute-ise against it before wrapping. Whether the
  // target is another playlist or a segment decides which route it goes to — and that decision uses the shared rule,
  // because a vixsrc variant playlist is a playlist with no extension.
  const wrap = (raw) => {
    let absolute;
    try {
      absolute = new URL(raw, target).toString();
    } catch {
      return raw;
    }
    return (
      origin +
      (isPlaylistUrl(absolute) ? '/playlist' : '/media') +
      '?url=' +
      encodeURIComponent(absolute) +
      '&ref=' +
      encodeURIComponent(ref) +
      keepH
    );
  };

  const rewritten = text
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      // Tags carry URLs too — the encryption key and the init segment are both `URI="…"`, and leaving either
      // unproxied means the browser asks the CDN directly and is refused.
      if (trimmed.startsWith('#')) return line.replace(/URI="([^"]+)"/g, (_, u) => 'URI="' + wrap(u) + '"');
      return wrap(trimmed);
    })
    .join('\n');

  setCors(res);
  res.writeHead(200, {
    'Content-Type': 'application/vnd.apple.mpegurl',
    'Cache-Control': 'no-store',
  });
  res.end(rewritten);
}

/**
 * Intro / credits timestamps.
 *
 * `api.introdb.app` answers with `Access-Control-Allow-Origin: https://introdb.app`, so a page on another origin is
 * refused by the browser. Measured server-side it is a plain 200 with no key and no bot check, so this route is just a
 * pass-through — the query string is forwarded untouched.
 */
const INTRO_DB = 'https://api.introdb.app/segments';

async function handleIntro(req, res, url) {
  const query = url.searchParams.toString();
  if (!query) return sendJson(res, 400, { error: 'no query' });
  try {
    const upstream = await fetch(INTRO_DB + '?' + query, {
      headers: {
        Accept: 'application/json',
        'User-Agent': BROWSER_UA,
      },
    });
    if (!upstream.ok) return sendJson(res, upstream.status, { error: 'introdb said ' + upstream.status });
    const body = await upstream.text();
    setCors(res);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (e) {
    return sendJson(res, 502, { error: 'upstream failed: ' + String(e && e.message) });
  }
}

const server = createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    setCors(res);
    res.writeHead(204);
    return res.end();
  }
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only' });

  const url = new URL(req.url ?? '/', 'http://' + (req.headers.host ?? 'localhost'));
  const route = url.pathname.replace(/\/+$/, '') || '/';

  const handle = () => {
    if (route === '/' || route === '/health') {
      return sendJson(res, 200, { ok: true, providers: PROVIDERS.map((p) => p.name), port: PORT });
    }
    if (route === '/resolve') return handleResolve(req, res, url);
    if (route === '/media') return handleMedia(req, res, url);
    if (route === '/playlist') return handlePlaylist(req, res, url);
    if (route === '/intro') return handleIntro(req, res, url);
    return sendJson(res, 404, { error: 'no such route: ' + route });
  };

  Promise.resolve()
    .then(handle)
    .catch((e) => {
      console.error('[proxy] ' + (e && e.stack ? e.stack : e));
      if (!res.headersSent) sendJson(res, 500, { error: String(e && e.message) });
      else res.end();
    });
});

server.listen(PORT, HOST, () => {
  console.log('[proxy] listening on http://' + HOST + ':' + PORT);
  console.log('[proxy] the web build assumes this address; `npm run web` starts both.');
});
