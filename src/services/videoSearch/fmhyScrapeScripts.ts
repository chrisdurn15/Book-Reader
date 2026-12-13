// The DOM-level half of the frontsideo extractor, ported from fmhy-extractor/engine.py and
// fmhy-extractor/config.py. It is deliberately free of React and of any transport: the same strings
// run inside Playwright on a server and inside the hidden React Native WebView on the device, so the
// on-device and remote paths cannot drift apart.

export type Frontside = { name: string; domain: string; searchPath: string; sources?: number; primary?: boolean };

// The list fmhy publishes lives in Markdown in its GitHub repo, and that is a far better thing to read
// than the rendered site: a fifth of the bytes, no VitePress chunk hashes to survive, and the "N Sources"
// count sits in the same line as the link.
export const SOURCES_MARKDOWN_URL = 'https://raw.githubusercontent.com/fmhy/edit/main/docs/video.md';

// The slice of Markdown between this "## Heading" and the next one. The headings carry a decorative
// marker ("## ▷ Multi-Server"), so anything that is not a word may sit between the hashes and the name.
function markdownSection(md: string, heading: string): string {
  const name = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('^##[^\\w\\n]*' + name + '\\b', 'im');
  const m = re.exec(md);
  if (!m) return '';
  const from = m.index + m[0].length;
  const rest = md.slice(from);
  const next = rest.search(/^##[^\w\n]/m);
  return next >= 0 ? rest.slice(0, next) : rest;
}

// Each bullet is one entry: "**⭐ [Name](url)**, [Mirror](url) - 13 Sources / notes". The first link is
// the site, the rest are its mirrors, and the count belongs to all of them.
export function parseFmhyMarkdown(md: string, headings: string[] = ['Multi-Server']): Frontside[] {
  const found: Frontside[] = [];
  const seenHost = new Set<string>();
  for (const heading of headings) {
    for (const line of markdownSection(md, heading).split(/\r?\n/)) {
      if (!/^\s*[*-]\s+/.test(line)) continue;
      const links = [...line.matchAll(/\[([^\]]{1,60})\]\((https?:\/\/[^)\s]+)\)/g)];
      if (links.length === 0) continue;
      const counted = /(\d{1,3})\s*sources?\b/i.exec(line);
      const sources = counted ? Number(counted[1]) : 0;
      links.forEach((link, index) => {
        const host = hostOfUrl(link[2]);
        if (!host || seenHost.has(host) || isBlockedHost(host)) return;
        seenHost.add(host);
        found.push({
          name: link[1].replace(/\*+/g, '').trim() || host,
          domain: host,
          searchPath: '/search/?q=',
          sources,
          primary: index === 0,
        });
      });
    }
  }
  return found;
}

// The anchors of each list item, the item's own link first and its mirrors after it.

// Bundled fallback list: used when fmhy cannot be reached, and merged in on every search. Kept to the
// sites measured playing episodes (FRONTSIDE-MINING.md). Aggregators are deliberately absent — one that
// shows six episodes of a seventy-three-episode show is incomplete, and an incomplete source costs more
// than it gives: a search spends its budget on it and a season it cannot list is simply missing.
export const FRONTSIDES: Frontside[] = [
  // The only one measured with both complete seasons and playback: every episode of Red Dwarf is a real
  // link (`/watch5445/red-dwarf/season-01-episode-06-me2`), and server 1 of fourteen played when asked.
  { name: 'tvids', domain: 'tvids.icu', searchPath: '/search?q=' },
  { name: 'ghostflix', domain: 'ghostflix.st', searchPath: '/search?q=' },
  { name: 'cinemaos', domain: 'cinemaos.in', searchPath: '/search?q=' },
  { name: 'movienerds', domain: 'movienerds.site', searchPath: '/search?q=' },
];

// A result card. `thumb` is the poster the site itself renders, and `kind` is what its URL says the
// title is ('movie' | 'show' | '' when the route does not say), so the list can label it.
export type FrontsideCard = { id: string; title: string; year: string; thumb?: string; kind?: string };
// One episode link from a show's page ("/watch/tv/326?season=2&episode=5"). The site's own player
// page, not a stream: playing it means reading the stream out of that page first.
export type FrontsideEpisode = { url: string; title: string };
export type FrontsideDetail = {
  urls: string[];
  episodes: FrontsideEpisode[];
  title: string;
  year: string;
  thumb: string;
  source: string;
  docTitle?: string;
  // The TMDB id this page is about, when the site says so — in the URL or in the player it embeds.
  tmdbId?: string;
  // True when the only URL is the site's own movie page (no embed could be read from the DOM).
  page?: boolean;
  // True when the episode list covers the first and last season the page advertises — see
  // episodesCoverSeasons(). Unset when the site lists nothing episodic.
  complete?: boolean;
};

export function searchUrl(fs: Frontside, query: string): string {
  return `https://${fs.domain}${fs.searchPath}${encodeURIComponent(query)}`;
}

// Card ids are path segments ("/movie/insomnia-2002" or "tv/5920"), sometimes already absolute.
export function detailUrl(fs: Frontside, id: string): string {
  if (/^https?:\/\//i.test(id)) return id;
  if (id.startsWith('/')) return `https://${fs.domain}${id}`;
  return `https://${fs.domain}/${id}`;
}

// Mirrors _player_urls in engine.py: keep real playable links, drop nav/sidebar and CF trace.
export function playerUrls(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    if (typeof raw !== 'string') continue;
    const u = raw.trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    if (u.includes('cdn-cgi/trace')) continue;
    if (!/^https?:\/\//i.test(u)) continue;
    if (/\/person\/|\/tv-shows\/|\/movie-genre\/|\/genre\//i.test(u)) continue;
    // A link with no path at all is the frontside's own root: navigation, not a player.
    const path = u.replace(/^https?:\/\/[^/]+/i, '');
    if (!path || path === '/') continue;
    out.push(u);
  }
  return out;
}

// Mirrors of the two regexes in engine.py, used to label how a URL should be played.
// ---- Reading fmhy's own list of sites ------------------------------------------------------------
// fmhy.net/video is a server-rendered VitePress page. Both the bold entries (the curated pick) and
// the plain links beside them (mirrors, clones, the rest of the section) are frontsides worth trying:
// in the streaming sections that is ~200 links over 145+ hosts, and the sites that played an episode
// the curated picks could not were not the bold ones. Mirrors are kept too, because they are not
// interchangeable: cinemaos.live/.tech/.me answered with a Cloudflare check while cinemaos.in played.
// Entries are ordered so each list item's own link comes before its mirrors.

// Which sections of fmhy.net/video are scraped. The multi-server section only: the full list is 246
// hosts, and walking it made a search slow enough to be useless, while the sites that actually played
// live here. The players they embed are in PROVIDER_TEMPLATES, which the retry uses directly, so
// coverage costs nothing where it matters. Widen this list if breadth ever matters more than speed.
export const SOURCE_SECTIONS = ['multi-server'];

// Hosts that are directories, social links or DRM services rather than scrapeable frontends.
const BLOCKED_HOSTS = [
  'youtube.com', 'youtu.be', 'twitch.tv', 'reddit.com', 'github.com', 'githubusercontent.com',
  'discord.gg', 'discord.com', 't.me', 'telegram.me', 'linktr.ee', 'google.com', 'justwatch.com',
  'tubitv.com', 'plex.tv', 'pluto.tv', 'amazon.com', 'roku.com', 'sling.com', 'cocytube',
  'kosmi.io', 'vaughn.live', 'rentry.co', 'fmhy.net', 'fmhy-grading.pages.dev', 'wikipedia.org',
  'imdb.com', 'tmdb.org', 'trakt.tv', 'letterboxd.com', 'reelgood.com', 'apple.com', 'netflix.com',
];

function hostOfUrl(url: string): string {
  const m = String(url ?? '').match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

export function isBlockedHost(host: string): boolean {
  return BLOCKED_HOSTS.some((b) => host === b || host.endsWith('.' + b));
}

// The slice of the page between this heading and the next h2/h3.
export function sectionSlice(html: string, id: string): string {
  const open = new RegExp(`<h[23][^>]*id="${id}"[^>]*>`, 'i').exec(html);
  if (!open) return '';
  const from = open.index + open[0].length;
  const rest = html.slice(from);
  const next = rest.search(/<h[23][^>]*id="/i);
  return next >= 0 ? rest.slice(0, next) : rest;
}

// The anchors of each list item, the item's own link first and its mirrors after it.
function listEntries(html: string): { href: string; text: string; sources: number }[] {
  const out: { href: string; text: string; sources: number }[] = [];
  for (const item of html.split(/<li[\s>]/i).slice(1)) {
    const anchors = [...item.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    // fmhy states how many sources each entry carries ("HydraHD, 2 - 13 Sources"), and that count is a
    // better ranking signal than anything measured from the markup: it is the site's own breadth.
    const plain = item.replace(/<[^>]+>/g, ' ');
    const counted = /(\d{1,3})\s*sources?\b/i.exec(plain);
    const sources = counted ? Number(counted[1]) : 0;
    for (const a of anchors) {
      const text = a[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      out.push({ href: a[1], text, sources });
    }
  }
  return out;
}

export function parseFmhySources(html: string): Frontside[] {
  const found: Frontside[] = [];
  const seenHost = new Set<string>();
  for (const id of SOURCE_SECTIONS) {
    for (const { href, text, sources } of listEntries(sectionSlice(html, id))) {
      const host = hostOfUrl(href);
      if (!host || seenHost.has(host) || isBlockedHost(host)) continue;
      seenHost.add(host);
      // Mirror anchors are labelled "2", "3", "4" — a number is not a name, and an app that says
      // "2: timed out" tells nobody anything. Fall back to the domain.
      const named = text.replace(/\s+/g, ' ').trim();
      const usable = named.length >= 3 && !/^\d+$/.test(named);
      found.push({ name: usable ? named : host, domain: host, searchPath: '/search/?q=', sources });
    }
  }
  return found;
}

// A site's mirrors share a label: hydrahd.app, hydrahd.com and hydrahd.info are one site three times.
// Searching three of them is searching one site, which is what made a search return nothing.
export function siteFamily(domain: string): string {
  const parts = String(domain ?? '').toLowerCase().split('.').filter(Boolean);
  return parts.length <= 2 ? parts[0] ?? domain : parts.slice(0, -1).join('.');
}

/** One site per family, keeping the order it was given (which is the rank order). */
export function onePerFamily(sites: Frontside[]): Frontside[] {
  const seen = new Set<string>();
  const out: Frontside[] = [];
  for (const site of sites) {
    const family = siteFamily(site.domain);
    if (seen.has(family)) continue;
    seen.add(family);
    out.push(site);
  }
  return out;
}

// These pages show one season at a time behind a control: a <select>, a "Season N" button, or a
// dropdown like comvie's and hydrahd's. Selecting a season is how the rest of the show is reached, so
// the reader can collect all of them instead of the one the page happened to open on.
export function selectSeasonExpression(season: number): string {
  return `() => {
  const want = ${JSON.stringify(String(season))};
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const sel = document.querySelector('select');
  if (sel) {
    for (const o of Array.from(sel.options)) {
      const t = norm(o.textContent);
      if (t === norm('season ' + want) || t === norm('series ' + want) || t === want) {
        sel.value = o.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
    }
  }
  // Buttons and list items that name the season, shortest label first so a wrapper is not clicked.
  const nodes = Array.from(document.querySelectorAll('button,a,li,option,div[role="option"],[class*="season" i]'))
    .filter((el) => {
      const t = norm(el.textContent);
      return (t === norm('season ' + want) || t === norm('series ' + want) || t === norm('s' + want) || t === want)
        && (el.textContent || '').trim().length < 24;
    });
  for (const el of nodes) {
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;
}

// The seasons a show page *advertises*, which is the honest yardstick for "complete": almost every one
// of these sites renders a season list (a select, a row of season links, "Season N" headings) before it
// renders any episodes. A page that advertises twelve seasons and links six episodes of the first is
// partial, and counting episodes alone cannot tell the difference.
export const READ_SEASONS_JS = `() => {
  const nums = new Set();
  const add = (n) => { n = Number(n); if (n >= 1 && n <= 100) nums.add(n); };
  for (const sel of Array.from(document.querySelectorAll('select'))) {
    for (const o of Array.from(sel.options)) {
      const t = (o.textContent || '').trim();
      const v = (o.value || '').trim();
      const byText = /^season\\s*(\\d{1,3})$/i.exec(t) || /^(\\d{1,3})$/.exec(t);
      if (byText) add(byText[1]);
      if (/^\\d{1,3}$/.test(v)) add(v);
    }
  }
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    const h = a.getAttribute('href') || '';
    const m = /\\/season\\/(\\d{1,3})/i.exec(h) || /[?&]season=(\\d{1,3})/i.exec(h)
      || /season[-_]?(\\d{1,3})[-_]/i.exec(h);
    if (m) add(m[1]);
  }
  for (const el of Array.from(document.querySelectorAll('option,h1,h2,h3,h4,button,li,span'))) {
    const m = /^season\\s*(\\d{1,3})$/i.exec((el.textContent || '').trim());
    if (m) add(m[1]);
  }
  const seasons = Array.from(nums).sort((a, b) => a - b);
  const last = seasons.length ? seasons[seasons.length - 1] : null;
  // The highest episode the page advertises for that last season, when it links them.
  let lastEpisodes = 0;
  if (last) {
    const re = new RegExp('season[/=_-]?' + last + '[^0-9]{0,24}?episode[/=_-]?(\\\\d{1,3})', 'i');
    for (const a of Array.from(document.querySelectorAll('a[href]'))) {
      const m = re.exec(a.getAttribute('href') || '');
      if (m) lastEpisodes = Math.max(lastEpisodes, Number(m[1]));
    }
  }
  return { seasons, lastSeason: last, lastEpisodes };
}`;

// Does an episode list cover what the page says the show has? First and last advertised season must be
// represented, and the last season must reach the episode the page advertises as its last.
export function episodesCoverSeasons(
  episodeUrls: string[],
  advertised: { seasons?: number[]; lastSeason?: number | null; lastEpisodes?: number } | null,
): boolean {
  const bySeason = new Map<number, number>();
  for (const url of episodeUrls) {
    const se = seasonEpisode(url);
    if (se.season == null || se.episode == null) continue;
    bySeason.set(se.season, Math.max(bySeason.get(se.season) ?? 0, se.episode));
  }
  const seasons = (advertised?.seasons ?? []).filter((n) => Number.isFinite(n));
  if (seasons.length === 0) {
    // Nothing advertised to compare with: several seasons listed, or enough episodes that it cannot be
    // a single displayed season.
    return bySeason.size >= 2 || episodeUrls.length >= 8;
  }
  const first = Math.min(...seasons);
  const last = Math.max(...seasons);
  if (!bySeason.has(first) || !bySeason.has(last)) return false;
  const wantLast = Number(advertised?.lastEpisodes ?? 0);
  if (wantLast > 0 && (bySeason.get(last) ?? 0) < wantLast) return false;
  return true;
}

// A show's page renders only the season it is showing, and its "Series I/II/…" dropdown swaps that
// list in place. The lists themselves come from JSON on the site's own origin, so the show id is all
// that is needed to get every episode — the dropdown never has to be driven.
// A show id, in any of the shapes these sites use: "/tv/326", "/watch/tv/326", "/details/tv/326"
// (cinewave), "/tv/red-dwarf/326" (watchseries), "/tv/225119-red-dwarf" (primeshows),
// "/media/tmdb-tv-326-red-dwarf".
export function showIdFromUrl(url: string): string | null {
  const s = String(url ?? '');
  const direct = s.match(/(?:\/(?:watch\/|details\/)?tv\/|tmdb-tv-)(\d{1,9})(?!\d)/i);
  if (direct) return direct[1];
  // The id after a slug segment, which is how watchseries.bar writes it.
  const slugged = s.match(/\/(?:tv|series|show)\/(?:[a-z0-9][a-z0-9-]*\/)(\d{1,9})(?=[/?#-]|$)/i);
  return slugged ? slugged[1] : null;
}

// Episode links keep their numbering in the query ("?season=1&episode=6"), so those two numbers are
// all that has to be rewritten for a season the page never displayed.
export function withSeasonEpisode(url: string, season: number, episode: number): string {
  return url
    .replace(/([?&](?:season|series|s)=)\d+/i, '$1' + season)
    .replace(/([?&](?:episode|ep|e)=)\d+/i, '$1' + episode);
}

const YOUTUBE_RE = /^https?:\/\/(?:(?:www\.)?youtube\.com\/embed\/|youtu\.be\/)/i;
const VIMEO_RE = /^https?:\/\/player\.vimeo\.com\/video\//i;
const DIRECT_RE =
  /^https?:\/\/(?:www\.)?(vidcloud(?:\.xyz|\.net)?|streamsb\.net|embedsito\.com|doodstream\.com|dood\.to|filemoon\.sx|fembed\.video|fembed\.io|votef\.[a-z]+|2embeds|videopk|filelions)\.[a-z0-9.-]+/i;

export function classifyProvider(urls: string[]): 'embed' | 'direct' | null {
  for (const u of urls) {
    if (YOUTUBE_RE.test(u) || VIMEO_RE.test(u)) return 'embed';
    if (DIRECT_RE.test(u)) return 'direct';
  }
  return null;
}

// The player lists one row per playable link; a raw URL as a row title is unreadable, so label it by
// what it actually is.
export function episodeLabel(url: string, index: number): string {
  const kind = classifyProvider([url]);
  const what = kind === 'embed' ? 'Embed player' : kind === 'direct' ? 'Direct stream' : 'Player';
  return what + ' ' + (index + 1);
}

// A frontside that ignores the query still renders its trending grid, which is how "red dwarf" came
// back as The Mentalist and Loki. A card is only accepted when its title contains *every* significant
// query word, as a whole word: one word was enough before, which accepted "The Shawshank Redemption"
// (red) and "Red Shoes and the Seven Dwarfs" (red, dwarf-but-wrong-title).
export function titleMatches(title: string, query: string): boolean {
  const words = (query.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3);
  if (words.length === 0) return true;
  const hay = String(title ?? '').toLowerCase();
  return words.every((w) =>
    new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)').test(hay),
  );
}

// Episode links carry their numbering in several shapes across these sites: "?season=2&episode=5",
// "/1/5", or a slug like "-s02e05-". Reading it back is what lets a TV show list real episodes
// instead of one anonymous "player" row.
export function seasonEpisode(url: string): { season: number | null; episode: number | null } {
  const qe = url.match(/[?&](?:episode|ep|e)=(\d+)/i);
  if (qe) {
    const qs = url.match(/[?&](?:season|series|s)=(\d+)/i);
    return { season: qs ? Number(qs[1]) : null, episode: Number(qe[1]) };
  }
  const se = url.match(/[?&](?:season|series|s)=(\d+)/i);
  // Path segments, as the full-season sites write them: "/season/1/episode/6" (hydrahd) and
  // "/season-01-episode-06-me2" (tvids).
  const seg = url.match(/\/season[/=_-]?(\d{1,2})\/episode[/=_-]?(\d{1,3})(?=[/?#-]|$)/i);
  if (seg) return { season: Number(seg[1]), episode: Number(seg[2]) };
  const dashed = url.match(/\bseason[-_ ]?(\d{1,2})[-_ ]?episode[-_ ]?(\d{1,3})\b/i);
  if (dashed) return { season: Number(dashed[1]), episode: Number(dashed[2]) };
  // "/tv/326/1/6" — the shape this app's own episode URLs use for a provider page
  // (vidlink.pro/tv/<id>/<s>/<e>). Without it every episode resolved as a *film*, which is how every
  // episode of a show played the same movie.
  const triple = url.match(/\/(?:tv|show|series)\/\d{1,9}\/(\d{1,2})\/(\d{1,3})(?:[/?#]|$)/i);
  if (triple) return { season: Number(triple[1]), episode: Number(triple[2]) };
  const slug = url.match(/\bs(?:eason)?[-_]?(\d{1,3})[-_ ]?e(?:p(?:isode)?)?[-_ ]?(\d{1,4})\b/i);
  if (slug) return { season: Number(slug[1]), episode: Number(slug[2]) };
  const pair = url.match(/\/(?:watch|episode|embed)\/[^/?#]+\/(\d+)\/(\d+)(?:[/?#]|$)/i);
  if (pair) return { season: Number(pair[1]), episode: Number(pair[2]) };
  return { season: se ? Number(se[1]) : null, episode: null };
}

// Detail pages usually autoplay a trailer in a YouTube/Vimeo iframe above the real player. It is a
// playable URL, so it would otherwise be offered first, and it is never the film. A frontside hosts
// its own trailers just as often ("/api/imdb-trailer-media/tt0094535.mp4"), and those matter more:
// they are ordinary media files, so nothing else distinguishes them from the episode.
export function isTrailerUrl(url: string): boolean {
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*(?:youtube\.com|youtu\.be|vimeo\.com)\//i.test(url)) return true;
  return /[/_.-]trailers?(?:[/_.-]|$)|imdb-video\.media-imdb\.com/i.test(url);
}

// The same show has the same TMDB id on every frontside, but each site puts that id and the episode
// numbers somewhere different: "/play?id=326&type=tv&season=1&episode=6", "/watch/show/326-red-dwarf/1/6",
// "/watch/tv/326?season=1&episode=6". Turning a page that played into a template means the next
// episode, and the next show, needs no search, no detail page and no episode list — one page load.
export function episodeTemplate(
  url: string,
  showId: string,
  season: number | null,
  episode: number | null,
): string | null {
  if (season == null || episode == null || !url) return null;
  let out = String(url);
  out = out.replace(new RegExp('([?&](?:season|series|s)=)' + season + '(?![0-9])', 'i'), '$1{s}');
  out = out.replace(new RegExp('([?&](?:episode|ep|e)=)' + episode + '(?![0-9])', 'i'), '$1{e}');
  // Path segments: "/watch/show/326-red-dwarf/1/6".
  out = out.replace(new RegExp('[/-]' + season + '/' + episode + '(?=[/?#]|$)'), '/{s}/{e}');
  if (/^\d+$/.test(showId)) {
    out = out.replace(new RegExp('([?&](?:id|show|tmdb)=)' + showId + '(?![0-9])', 'i'), '$1{id}');
    out = out.replace(new RegExp('/' + showId + '(?=[/?#-]|$)', 'g'), '/{id}');
    // A slug that carries the id ("/326-red-dwarf") is part of the show, not of the route.
    out = out.replace(/\{id\}[-_][a-z0-9-]+/gi, '{id}');
  }
  // Without a season and an episode it is not a template, just the page it came from.
  return /\{s\}/.test(out) && /\{e\}/.test(out) ? out : null;
}

export function applyEpisodeTemplate(
  template: string,
  showId: string,
  season: number,
  episode: number,
): string {
  return String(template)
    .replace(/\{id\}/g, showId)
    .replace(/\{s\}/g, String(season))
    .replace(/\{e\}/g, String(episode));
}

// The players the aggregators embed, addressing an episode by TMDB id alone. They are what a site like
// VylaTube cycles through with its "Next Server" button, and the one that played the episode nothing
// else could (VidLink) answers with no aggregator in front of it. Trying these first means a retry costs
// one page load instead of a search, a detail page and an episode list. Measured against Red Dwarf S1E6
// in FRONTSIDE-MINING.md; `orderForRetry` moves whichever plays to the front.
//
// The other four providers VylaTube lists (Cinezo, CineSrc, FlaxMovies, nxsha, VidBolt, VidFast) answer
// only inside their aggregator, so they are not here: the way to rediscover one is to run VylaTube's
// `#embedServerBtn` → "Next Server" cycle, not to embed it directly.
export const PROVIDER_TEMPLATES: string[] = [
  'https://vidlink.pro/tv/{id}/{s}/{e}',
  'https://ghostflix.st/play?id={id}&type=tv&season={s}&episode={e}',
  'https://cinemaos.in/watch/tv/{id}?season={s}&episode={e}',
  'https://movienerds.site/watch/tv/{id}?season={s}&episode={e}',
];

// A poster for any title whose TMDB id is known, generated on demand. Several of these sites use exactly
// this for their share images, and it means a source with no artwork of its own still gets a card with a
// picture instead of a blank row.
export function posterForId(id: string, kind?: 'movie' | 'show'): string {
  if (!id || !/^\d+$/.test(id)) return '';
  return 'https://tmdb-og-generator.vercel.app/api/og?type=' + (kind === 'movie' ? 'movie' : 'tv') + '&id=' + id;
}

// The TMDB-backed frontsides address a show by its TMDB id, which is the same number in every one of
// them: an episode one site cannot serve can be looked for on another without searching at all. The
// routes are the ones the sweep actually met: arrowtv's "/tv/{id}", comvie's "/title/tv/{id}",
// cinewave's "/details/tv/{id}" and youshows' "/watch/tv/{id}".
export function showUrlsForId(fs: Frontside, id: string): string[] {
  return [
    `https://${fs.domain}/tv/${id}`,
    `https://${fs.domain}/watch/tv/${id}`,
    `https://${fs.domain}/details/tv/${id}`,
    `https://${fs.domain}/title/tv/${id}`,
    `https://${fs.domain}/series/${id}`,
  ];
}

// Which search-route family a URL belongs to. A site's search route is worth remembering, but the
// query inside it is not: storing the family means a learned recipe still applies to another word, and
// it survives a mirror changing its domain.
export function candidateFamily(url: string): string {
  const u = String(url ?? '').toLowerCase();
  if (/\/search\/movie\//.test(u)) return 'search-movie';
  if (/\/search\/\?q=/.test(u)) return 'search-q-slash';
  if (/\/search\?q=/.test(u)) return 'search-q';
  if (/\/browse\//.test(u)) return 'browse';
  if (/\/\?q=/.test(u)) return 'home-q';
  if (/\/search\//.test(u)) return 'search-path';
  return 'other';
}

// Reorders a site's search candidates so the family that worked for it (or for a site it looks like)
// is tried first, and everything else keeps the default order.
export function preferCandidateFamily(urls: string[], family: string | undefined): string[] {
  if (!family) return urls;
  const first = urls.filter((u) => candidateFamily(u) === family);
  if (first.length === 0) return urls;
  return [...first, ...urls.filter((u) => candidateFamily(u) !== family)];
}

// Search URLs differ per frontside and have changed over time, so try the configured pattern first
// and then the common alternatives before deciding the site has no results for the query.
export function searchCandidates(fs: Frontside, query: string): string[] {
  const q = encodeURIComponent(query);
  const urls = [
    // Path-based search. catflix serves results at /search/movie/<q> (which canonicalises to
    // /browse/<q>) and many TMDB-backed frontsides copy that shape; ?q= returns the home grid.
    `https://${fs.domain}/search/movie/${q}`,
    `https://${fs.domain}/search?q=${q}`,
    searchUrl(fs, query),
    `https://${fs.domain}/?q=${q}&search=1`,
    `https://${fs.domain}/browse/${q}`,
  ];
  return Array.from(new Set(urls));
}

// Keep embeds (other hosts) and the frontside's own player routes, but drop links back to other
// detail pages: those are navigation, and following them loses the player we are looking for.
export function playerUrlsForHost(urls: unknown, host: string): string[] {
  const base = host.toLowerCase();
  return playerUrls(urls).filter((u) => {
    const m = u.match(/^https?:\/\/([^/?#]+)([^?#]*)/i);
    if (!m) return false;
    const other = m[1].toLowerCase();
    const sameSite = other === base || other.endsWith('.' + base) || base.endsWith('.' + other);
    if (!sameSite) return true;
    // Same-site: keep player routes ("/watch/…", "/movie/x/watch", "/embed/…"), drop detail pages.
    return /\/(watch|player|embed|e|v)(\/|$)/i.test(m[2]);
  });
}

// The app turns a frontsideo title into an id the API can be asked for again (/result/<id>).
export function slugId(title: string, fallback: string): string {
  const slug = title
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return slug || fallback;
}

// NOTE: the scripts below are plain ECMAScript evaluated inside the frontside page. Keep them free
// of TypeScript and of app helpers.

// Port of _SEARCH_JS: read the rendered result cards. The poster is taken from the card's own <img>,
// because a result with no picture is a blank row in the app and these grids always render one.
export const READ_CARDS_JS = `() => {
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const cards = [];
  const seen = new Set();
  const posterOf = (node) => {
    if (!node) return '';
    const img = node.tagName === 'IMG' ? node : node.querySelector('img');
    if (!img) {
      // Older clones paint the poster as a CSS background instead of an <img>.
      const holders = [node, ...node.querySelectorAll('div,span,a,li')].slice(0, 6);
      for (const holder of holders) {
        let bg = '';
        try { bg = getComputedStyle(holder).backgroundImage || ''; } catch (e) {}
        const m = /url\\(["']?(.+?)["']?\\)/.exec(bg);
        if (!m || !m[1] || /^data:/i.test(m[1])) continue;
        try { return new URL(m[1], location.href).href; } catch (e) { return m[1]; }
      }
      return '';
    }
    let src = img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || '';
    if (!src) {
      const set = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
      src = (set.split(',')[0] || '').trim().split(' ')[0];
    }
    if (!src || /^data:/i.test(src)) return '';
    try { return new URL(src, location.href).href; } catch (e) { return src; }
  };
  const kindOf = (id) => {
    const s = String(id).toLowerCase();
    if (/\\/(tv|series|show)\\//.test(s) || /tmdb-tv-/.test(s)) return 'show';
    if (/\\/movie\\//.test(s) || /tmdb-movie-/.test(s)) return 'movie';
    return '';
  };
  // Buttons that look like cards because they are links with an icon: "Play", "More Info", a platform
  // logo. They are not results, and a list of them is what made a search look empty of real titles.
  const UI_WORD = /^(play|watch( now)?|more info|info|details|add to (list|watchlist|favorites)|browse( .*)?|trailer|see all|view all|show all|sign in|log in|home|movies|tv|shows|search|menu|share|download|close|next|back)$/i;
  const isUiCard = (title, thumb) => {
    const t = String(title || '').trim();
    if (UI_WORD.test(t)) return true;
    if (/\\.svg(?:\\?|$)/i.test(thumb || '')) return true;
    return false;
  };
  const add = (id, title, year, thumb) => {
    if (!id) return;
    id = String(id).split('?')[0].split('#')[0].trim().replace(/\\/$/, '');
    if (!id) return;
    if (!title) {
      // Poster-only cards carry no text at all (catflix renders <a><img alt="">), but the URL slug
      // still names the title: "/media/tmdb-tv-326-red-dwarf" -> "red dwarf".
      const seg = id.split('/').filter(Boolean).pop() || id;
      title = seg
        .replace(/^tmdb-(movie|tv)-\\d+-/i, '')
        .replace(/^(movie|tv|watch|series|media)-/i, '')
        .replace(/[-_]+/g, ' ');
    }
    if (seen.has(id)) return;
    if (isUiCard(title, thumb)) return;
    seen.add(id);
    cards.push({
      id,
      title: String(title).trim().replace(/\\s+/g, ' ').slice(0, 80),
      year: year || '',
      thumb: thumb || '',
      kind: kindOf(id),
    });
  };
  // 1) The cards the frontsides mark up explicitly (same selector as engine.py).
  $$('[data-media-card="true"]').forEach((c) => {
    let href = '';
    try { href = c.getAttribute('data-navigation-href') || ''; } catch (e) {}
    if (!href) { const a = c.querySelector('a[href]'); if (a) href = a.getAttribute('href') || ''; }
    let title = '';
    try { const img = c.querySelector('img'); if (img && img.getAttribute('alt')) title = img.getAttribute('alt'); } catch (e) {}
    if (!title) { try { title = c.textContent || ''; } catch (e) {} }
    if (!title || !href) return;
    if (title.replace(/\\d+/g, '') === title && /^(Home|Menu|Movies|TV|Shows|Login|Search|Results|Discover)/i.test(title)) return;
    add(href, title, '', posterOf(c));
  });
  // 2) Fallback for sites that changed their markup: poster/title links, not just known routes.
  //    Many SPAs render results as <a><img alt="Title"></a> with arbitrary paths.
  if (cards.length === 0) {
    $$('a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (/^\\s*(#|javascript:|mailto:|tel:)/i.test(href)) return;
      const img = a.querySelector('img');
      const path = href.replace(/^https?:\\/\\/[^/]+/i, '');
      // A poster image is enough; without one, require a detail-looking route.
      if (!img && !/(\\/movie\\/|\\/watch\\/|\\/tv\\/|\\/series\\/|\\/title\\/)/i.test(href)) return;
      if (!path || path === '/' || /^\\/(search|genre|movies?|tv|shows?|anime|watchlist|login|signup|dmca|settings)\\/?$/i.test(path)) return;
      let title = '';
      if (img && img.getAttribute('alt')) title = img.getAttribute('alt');
      if (!title) title = a.getAttribute('title') || a.getAttribute('aria-label') || '';
      if (!title) title = a.textContent || '';
      title = String(title).trim().replace(/\\s+/g, ' ');
      // An empty title is fine: add() derives one from the URL slug.
      add(href, title, '', posterOf(img || a));
    });
  }
  return cards.slice(0, 24);
}`;

// What kind of site this is, in the terms that decide how to search it: the framework it is built on,
// whether it has a search box, and whether its results are anchors. Recorded per site so a renamed or
// mirrored domain with the same shape inherits the recipe that worked instead of being new code.
export const READ_SITE_FINGERPRINT_JS = `() => {
  const has = (sel) => { try { return !!document.querySelector(sel); } catch (e) { return false; } };
  const scripts = Array.from(document.querySelectorAll('script'));
  const inline = (needle) => scripts.some((s) => (s.textContent || '').indexOf(needle) >= 0);
  const generator = (document.querySelector('meta[name="generator"]') || {}).content || '';
  const framework = has('script#__NEXT_DATA__') || inline('self.__next_f') ? 'next'
    : has('script#__NUXT_DATA__') ? 'nuxt'
    : /vitepress/i.test(generator) ? 'vitepress'
    : scripts.some((s) => /\\/assets\\/.*\\.js/i.test(s.getAttribute('src') || '')) ? 'vite'
    : 'plain';
  const box = has('input[type="search"], input[name="q"], input[name="s"], input[placeholder*="earch"]');
  const cardLike = document.querySelectorAll('[data-media-card="true"]').length;
  const anchors = document.querySelectorAll('a[href]').length;
  return { framework, box, cards: cardLike > 0 || anchors > 40 };
}`;

// Some sites hide the search input behind a magnifier button; click it before trying to type.
export const OPEN_SEARCH_JS = `() => {
  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"], [aria-label]'));
  for (const el of nodes) {
    const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.textContent || '')).toLowerCase();
    if (!label.includes('search')) continue;
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;

// Types the query into the site's own search box and submits it. Several frontsides ignore the
// ?q= parameter entirely and only search when the box is used, so this is the reliable fallback.
export function typeSearchExpression(query: string): string {
  return `() => {
  const box = document.querySelector('input[type="search"], input[name="q"], input[name="s"], input[placeholder*="earch"], input[placeholder*="Search"]');
  if (!box) return false;
  const value = ${JSON.stringify(query)};
  try { box.focus(); } catch (e) {}
  try {
    const proto = box.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    box.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
  } catch (e) {
    return false;
  }
  try {
    if (box.form && box.form.requestSubmit) box.form.requestSubmit();
    else if (box.form && box.form.submit) box.form.submit();
  } catch (e) {}
  return true;
}`;
}

// The server list is usually collapsed behind a "Servers" / "Select a Server" control. Opening it first
// is what turns one visible default into the whole list.
export const OPEN_SERVERS_JS = `() => {
  for (const el of Array.from(document.querySelectorAll('button,a,[role="button"],[class*="iframe-button" i]'))) {
    const t = ((el.textContent || '') + ' ' + (el.getAttribute('title') || '') + ' ' + (el.className || '')).toLowerCase();
    if (!/select a server|choose a server|servers|server list|switch server/.test(t)) continue;
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;

// A player usually mounts with one server already chosen and keeps the rest behind a menu. A dead first
// server then looks exactly like "no stream at all" — which is how sites were written off wrongly — so
// the resolver reads the alternatives the page offers and tries them.
export const READ_SERVERS_JS = `() => {
  const out = [];
  // Labels that describe the menu rather than a server: hydrahd offers "Select a Server" and
  // "(Original)" and neither is a choice.
  const generic = /^(select a server|choose a server|servers?|server list|switch server|premium|\\(original\\)|original|auto|hd|sd|quality|settings|close)$/i;
  const sel = document.querySelector('select');
  if (sel) { for (const o of sel.options) { const t = (o.textContent || '').trim(); if (t && !generic.test(t)) out.push(t); } }
  const nodes = document.querySelectorAll('button,a,li,[class*="server" i],[class*="source" i],[class*="iframe-button" i]');
  for (const el of nodes) {
    const t = (el.textContent || '').trim();
    if (!t || t.length > 40 || generic.test(t)) continue;
    const cls = (el.className || '').toString();
    if (!/server|source|vid|embed|original|auto/i.test(t + ' ' + cls)) continue;
    if (/^(play|watch|share|download|like|subscribe|auto-next|cinema)$/i.test(t)) continue;
    out.push(t);
  }
  return Array.from(new Set(out)).slice(0, 8);
}`;

export function pickServerExpression(name: string): string {
  return `() => {
  const name = ${JSON.stringify(name)};
  const sel = document.querySelector('select');
  if (sel) {
    for (const o of sel.options) {
      if ((o.textContent || '').trim() !== name) continue;
      sel.value = o.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
  }
  const nodes = document.querySelectorAll('button,a,li,[class*="server" i],[class*="source" i],[class*="iframe-button" i]');
  for (const el of nodes) {
    if ((el.textContent || '').trim() !== name) continue;
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;
}

// Some frontsides only show a "Play" control on the detail page and then swap in the player. The label
// pass finds ones that say so; the selector pass finds the many that don't — hydrahd's player is an
// 80x80 `.video-play-button` with no text at all, and pressing it is what mounts the provider iframe
// (and the "select a server" options its own page describes).
export const CLICK_PLAY_JS = `() => {
  const nodes = Array.from(document.querySelectorAll('a[href], button, [role="button"]'));
  for (const el of nodes) {
    const label = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '')).toLowerCase();
    const href = el.getAttribute('href') || '';
    if (/watchlist|watch list|add to|save to|trailer/i.test(label)) continue;
    if (!/play|watch|stream/i.test(label) && !/\\/(watch|play)\\//i.test(href)) continue;
    try { el.click(); return true; } catch (e) {}
  }
  const overlays = '.video-play-button, [class*="play-button"], [class*="playButton"], [class*="play_button"], .vjs-big-play-button, .jw-big-play, [class*="play-overlay"], [class*="play-overlay"], [class*="poster-play"], [class*="cover-play"]';
  for (const el of Array.from(document.querySelectorAll(overlays))) {
    let r;
    try { r = el.getBoundingClientRect(); } catch (e) { continue; }
    // A real control on screen, not a hidden template of one.
    if (!r || r.width < 16 || r.height < 16) continue;
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;

// Every episode of a show, read from the site's own JSON in one round trip. `template` is an episode
// link the page did show, so the numbering is rewritten in the site's own shape rather than assumed.
// Returns [] when the site does not answer with a season list, which is the case for films.
export function showEpisodesExpression(id: string, template: string): string {
  return `() => {
  const id = ${JSON.stringify(id)};
  const template = ${JSON.stringify(template)};
  const get = function (url) {
    return fetch(url, { credentials: 'include' }).then(function (r) { return r && r.ok ? r.json() : null; }).catch(function () { return null; });
  };
  const withNumbers = function (url, season, episode) {
    return url.replace(/([?&](?:season|series|s)=)\\d+/i, '$1' + season)
              .replace(/([?&](?:episode|ep|e)=)\\d+/i, '$1' + episode);
  };
  return get('/api/tv-seasons?id=' + encodeURIComponent(id)).then(function (listed) {
    const seasons = listed && Array.isArray(listed.seasons) ? listed.seasons : [];
    const wanted = seasons.map(function (s) { return s && Number(s.season_number); }).filter(function (n) { return isFinite(n); });
    return Promise.all(wanted.map(function (n) {
      return get('/api/tv-episodes?id=' + encodeURIComponent(id) + '&season=' + n).then(function (r) {
        const eps = r && Array.isArray(r.episodes) ? r.episodes : [];
        return eps.map(function (e) {
          const num = Number(e && e.episode_number);
          if (!isFinite(num)) return null;
          return { url: withNumbers(template, n, num), title: String((e && e.name) || '').slice(0, 90) };
        }).filter(Boolean);
      });
    })).then(function (groups) {
      return groups.reduce(function (all, g) { return all.concat(g); }, []).slice(0, 500);
    });
  });
}`;
}

// These players give up when every backend refuses in the same window ("No working sources found")
// and show a Retry button. The backends are load-balanced, so asking again is what turns that
// failure into a stream.
export const RETRY_PLAYER_JS = `() => {
  const nodes = Array.from(document.querySelectorAll('button, a, [role="button"]'));
  for (const el of nodes) {
    const label = ((el.textContent || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).toLowerCase();
    if (!/retry|try again|reload|another source|try another|switch server/.test(label)) continue;
    try { el.click(); return true; } catch (e) {}
  }
  return false;
}`;

// Port of _EXTRACTOR_JS: collect episode links, playable embeds/files, title, year and poster.
export const READ_DETAIL_JS = `() => {
  const abs = (u) => { try { return new URL(u, window.location.href).href; } catch (e) { return u; } };
  const seen = new Set();
  const urls = [];
  const add = (u) => {
    if (!u) return;
    u = String(u).trim();
    if (!u) return;
    const full = abs(u);
    if (seen.has(full)) return;
    seen.add(full);
    urls.push(full);
  };
  // Episode rows first: they are what a TV show needs, and they must not be repeated as players.
  const episodes = [];
  const seenEp = new Set();
  Array.from(document.querySelectorAll('a[href]')).forEach((a) => {
    const raw = a.getAttribute('href') || '';
    if (!raw || /^\\s*(#|javascript:|mailto:|tel:)/i.test(raw)) return;
    const url = abs(raw);
    if (!/[?&]episode=/i.test(url) && !/\\/(episode|episodes|ep)\\//i.test(url) && !/season[/=_-]?\\d+[/=_-]?episode/i.test(url)) return;
    if (seenEp.has(url)) return;
    seenEp.add(url);
    let title = '';
    const el = a.querySelector('b, strong, h3, h4, [class*="title"], [class*="name"]');
    if (el) title = (el.textContent || '').trim();
    if (!title) title = (a.getAttribute('aria-label') || '').trim();
    if (!title) { const img = a.querySelector('img'); if (img) title = (img.getAttribute('alt') || '').trim(); }
    if (/^(E|Ep|Episode)\\s*\\d+$/i.test(title)) title = '';
    episodes.push({ url, title: title.replace(/\\s+/g, ' ').slice(0, 90) });
  });
  Array.from(document.querySelectorAll('iframe')).forEach((el) => add(el.getAttribute('src') || el.getAttribute('data-src')));
  Array.from(document.querySelectorAll('video')).forEach((el) => {
    add(el.currentSrc || el.getAttribute('src') || el.getAttribute('data-src'));
    Array.from(el.querySelectorAll('source')).forEach((s) => add(s.getAttribute('src')));
  });
  Array.from(document.querySelectorAll('[data-provider-url]')).forEach((el) => add(el.getAttribute('data-provider-url')));
  // The frontside's own player route ("/watch/tv/326"), but not an episode link (already listed).
  Array.from(document.querySelectorAll('a[href]')).forEach((el) => {
    const raw = el.getAttribute('href') || '';
    if (!/\\/(watch|player|embed|play)(\\/|\\?|$)/i.test(raw)) return;
    if (seenEp.has(abs(raw))) return;
    add(raw);
  });
  let title = '';
  try { title = (document.querySelector('h1') || {}).textContent || ''; } catch (e) {}
  let year = '';
  try { year = (document.querySelector('h2') || {}).textContent || ''; } catch (e) {}
  let thumb = '';
  try { const m = document.querySelector('meta[property="og:image"]'); if (m) thumb = m.getAttribute('content') || ''; } catch (e) {}
  // Not every page has og:image, and the poster is usually right there as an <img> — hydrahd's is
  // alt="Red Dwarf poster" on a TMDB url. Without this the title card has no picture at all.
  if (!thumb) {
    try {
      const imgs = Array.from(document.querySelectorAll('img'));
      const isLogo = (i) => /logo|icon|sprite|avatar/i.test((i.getAttribute('alt') || '') + ' ' + (i.className || ''));
      const pick = imgs.find((i) => /poster|cover|keyart/i.test(
          (i.getAttribute('alt') || '') + ' ' + (i.className || '') + ' ' + ((i.parentElement && i.parentElement.className) || '')))
        || imgs.find((i) => /image\\.tmdb\\.org\\/t\\/p\\//i.test(i.currentSrc || i.src || '') && !isLogo(i))
        // Some clones serve their own artwork with no hint in the markup: a poster is the one image on
        // the page that is big and taller than it is wide, so that is the last thing to try.
        || imgs.find((i) => !isLogo(i) && i.naturalWidth >= 180 && i.naturalHeight >= 240
          && i.naturalHeight > i.naturalWidth)
        || null;
      if (pick) thumb = new URL(pick.currentSrc || pick.src, location.href).href;
    } catch (e) {}
  }
  return {
    urls, episodes,
    title: String(title).replace(/\\s+/g, ' ').trim(),
    year: String(year).trim(),
    thumb,
    docTitle: String(document.title || ''),
    source: document.domain,
  };
}`;

// Runs before the page's own scripts, in every frame. These players never put the stream in the DOM:
// hls.js fetches it with XHR and hands a blob to <video>. Resource timing is therefore the only
// place the real URL appears, and reading it there is what lets the app play the video itself
// instead of showing the site's page.
export const MEDIA_SCAN_JS = `(function () {
  if (window.__fmhyMediaScan) return;
  window.__fmhyMediaScan = 1;
  var seen = {};
  var MEDIA = /\\.(m3u8|mp4|mpd|m4v|webm)(?:[?#]|$)/i;
  var post = function (payload) {
    try { window.ReactNativeWebView.postMessage(JSON.stringify(payload)); } catch (e) {}
  };
  var scan = function () {
    var list;
    try { list = performance.getEntriesByType('resource'); } catch (e) { return; }
    for (var i = 0; i < list.length; i++) {
      var u = list[i] && list[i].name;
      if (!u || seen[u]) continue;
      if (!MEDIA.test(u)) continue;
      seen[u] = 1;
      post({ __fmhyMedia: { url: u, page: location.href, hls: /\\.m3u8/i.test(u) } });
    }
    // This browser is never seen, so a player that starts here would be heard and not watched.
    try {
      var players = document.querySelectorAll('video, audio');
      for (var j = 0; j < players.length; j++) { if (!players[j].muted) players[j].muted = true; }
    } catch (e) {}
  };
  scan();
  try { setInterval(scan, 700); } catch (e) {}
})();
true;`;

// True while Cloudflare's interstitial is still up. The hidden WebView has to clear it the same way
// Playwright does: by running the challenge JS, which the page does on its own once it is loaded.
export const READ_PAGE_STATE_JS = `() => {
  const text = document.body ? document.body.innerText.slice(0, 3000) : '';
  const challenge = /just a moment|checking your browser|verify you are human|enable javascript and cookies|attention required/i.test(text);
  return { ready: document.readyState !== 'loading', challenge, text: text.slice(0, 200) };
}`;
