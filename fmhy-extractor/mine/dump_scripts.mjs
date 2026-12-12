// Dumps the app's real page scripts, so the miner drives each site exactly as the app does.
// Run from the repository root:  node --experimental-strip-types fmhy-extractor/mine/dump_scripts.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..');
const m = await import(
  'file:///' + join(repo, 'src/services/videoSearch/fmhyScrapeScripts.ts').replace(/\\/g, '/')
);

writeFileSync(join(here, 'scripts.json'), JSON.stringify({
  cards: m.READ_CARDS_JS,
  detail: m.READ_DETAIL_JS,
  scan: m.MEDIA_SCAN_JS,
  click: m.CLICK_PLAY_JS,
  open: m.OPEN_SEARCH_JS,
  retry: m.RETRY_PLAYER_JS,
  type: m.typeSearchExpression('red dwarf'),
  searchPaths: ['/search?q=red%20dwarf', '/search/?q=red%20dwarf', '/search/movie/red%20dwarf',
                '/browse/red%20dwarf', '/?q=red%20dwarf&search=1', '/search/red%20dwarf'],
}, null, 1));
console.log('wrote scripts.json next to this file');
