// Sweep the provider registry: does each provider still resolve a known film and a known episode, and
// does its stream actually deliver bytes?
//
// This is SOURCE-ROTATION.md §5 step 2-5, run from a machine rather than the phone:
//   resolve → classify → (probe the stream) → write a status document → diff the curated feeds.
//
// Node has fetch, and `resolvers.ts` imports nothing local, so the very same protocol code the app runs
// is what gets swept here.
//
//   node --experimental-strip-types fmhy-extractor/mine/sweep_sources.mjs [--json out.json]

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const resolvers = await import(
  'file:///' + join(repo, 'src/services/videoSearch/resolvers.ts').replace(/\\/g, '/')
);

// The two fixtures: a film and a TV episode, so a movie-only or TV-only resolver is exposed.
const FIXTURES = [
  { label: 'film 603', tmdbId: '603', season: null, episode: null, minDuration: 60 * 60 },
  { label: 'S1E6 326', tmdbId: '326', season: 1, episode: 6, minDuration: 20 * 60 },
];

const PROVIDERS = [
  { id: 'vidlink', run: (f) => resolvers.resolveVidLink(f.tmdbId, f.season, f.episode) },
  { id: 'vixsrc', run: (f) => resolvers.resolveVixSrc(f.tmdbId, f.season, f.episode) },
];

const UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** Does the CDN actually deliver the first kilobyte? The API answering is not the stream playing. */
async function probeBytes(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const r = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': UA, Range: 'bytes=0-1023', ...headers },
    });
    const body = await r.arrayBuffer().catch(() => new ArrayBuffer(0));
    return { status: r.status, bytes: body.byteLength, type: r.headers.get('content-type') || '' };
  } catch (e) {
    return { status: 0, bytes: 0, error: e instanceof Error ? e.message.slice(0, 60) : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

async function sweep() {
  const results = [];
  for (const provider of PROVIDERS) {
    for (const fixture of FIXTURES) {
      const started = Date.now();
      const entry = { provider: provider.id, fixture: fixture.label, at: new Date().toISOString() };
      let media = null;
      try {
        media = await provider.run(fixture);
      } catch (e) {
        entry.class = 'threw';
        entry.evidence = e instanceof Error ? e.message.slice(0, 80) : String(e);
      }
      entry.resolveMs = Date.now() - started;
      if (!entry.class && !media) {
        entry.class = 'no-answer';
        entry.evidence = 'the API returned nothing for this fixture';
      } else if (!entry.class) {
        entry.streams = 1;
        entry.durationSec = media.durationSeconds ?? null;
        entry.streamHost = (media.url.match(/^https?:\/\/([^/?#]+)/i) ?? [])[1] || '';
        // Gate 2: a reported duration under the fixture's floor is an advert, not the title.
        if (media.durationSeconds != null && media.durationSeconds < fixture.minDuration) {
          entry.class = 'advert';
          entry.evidence = 'reported ' + media.durationSeconds + 's, expected >= ' + fixture.minDuration;
        } else {
          const probed = await probeBytes(media.url, media.headers);
          entry.httpStatus = probed.status || null;
          entry.bytes = probed.bytes;
          if (probed.status >= 200 && probed.status < 300 && probed.bytes > 0) {
            entry.class = 'ok';
            entry.evidence = 'resolved and delivered ' + probed.bytes + ' bytes (' + (probed.type || '?') + ')';
          } else {
            // The provider resolved; the network refused the bytes. That is evidence about the network,
            // not about the provider — the class exists so the two are never confused.
            entry.class = 'ok-no-bytes';
            entry.evidence = 'resolved; CDN answered ' + (probed.status || probed.error || 'no status');
          }
        }
      }
      results.push(entry);
      console.log(
        [
          entry.provider.padEnd(8),
          entry.fixture.padEnd(9),
          String(entry.class).padEnd(12),
          String(entry.resolveMs + 'ms').padEnd(7),
          entry.durationSec ? Math.round(entry.durationSec / 60) + 'min' : '-',
          entry.evidence || '',
        ].join(' '),
      );
    }
  }
  return { generatedAt: new Date().toISOString(), schemaVersion: 1, fixtures: FIXTURES.length, results };
}

/** New provider ids in a curated feed are candidates, never promotions. */
async function diffFeeds() {
  const feeds = {
    kunai: 'https://raw.githubusercontent.com/KitsuneKode/kunai/main/apps/docs/lib/generated-provider-status.json',
  };
  const known = new Set(PROVIDERS.map((p) => p.id));
  const found = {};
  for (const [name, url] of Object.entries(feeds)) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok) {
        found[name] = { error: 'HTTP ' + r.status };
        continue;
      }
      const doc = await r.json();
      const ids = (doc.providers ?? []).map((p) => p.id).filter(Boolean);
      const alive = (doc.providers ?? [])
        .filter((p) => p.qualifiedForDefaultPlayback || p.effectiveStatus === 'ok')
        .map((p) => p.id);
      found[name] = {
        generatedAt: doc.generatedAt ?? null,
        seen: ids.length,
        healthy: alive,
        newToUs: ids.filter((id) => !known.has(id)),
      };
    } catch (e) {
      found[name] = { error: e instanceof Error ? e.message.slice(0, 60) : String(e) };
    }
  }
  return found;
}

const report = await sweep();
report.feeds = await diffFeeds();

const outIndex = process.argv.indexOf('--json');
const target = outIndex > 0 ? process.argv[outIndex + 1] : join(here, 'sources-status.json');
writeFileSync(target, JSON.stringify(report, null, 1));

console.log('\nfeeds:', JSON.stringify(report.feeds, null, 1));
console.log('\nwrote', target);
