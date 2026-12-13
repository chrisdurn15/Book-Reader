// On-device frontsideo search: the same DOM scripts the Python extractor runs under Playwright are
// executed here inside a hidden react-native-webview. That gives iOS a working extractor without any
// native code, and gives Android a path that does not depend on a `python3` binary being present.
//
// Why a WebView and not fetch(): the frontsides sit behind Cloudflare and render their results with
// client-side JavaScript. A plain `fetch` gets an interstitial; a real WKWebView/Android WebView runs
// the challenge like Chrome does and then has the rendered DOM.

import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import type { Episode, VideoItem, VideoResult, Want } from '../archiveVideo';
import {
  CLICK_PLAY_JS,
  MEDIA_SCAN_JS,
  OPEN_SEARCH_JS,
  READ_CARDS_JS,
  READ_DETAIL_JS,
  READ_PAGE_STATE_JS,
  OPEN_SERVERS_JS,
  RETRY_PLAYER_JS,
  READ_SERVERS_JS,
  pickServerExpression,
  PROVIDER_TEMPLATES,
  READ_SITE_FINGERPRINT_JS,
  READ_SEASONS_JS,
  applyEpisodeTemplate,
  candidateFamily,
  episodesCoverSeasons,
  selectSeasonExpression,
  onePerFamily,
  posterForId,
  preferCandidateFamily,
  classifyProvider,
  detailUrl,
  episodeLabel,
  episodeTemplate,
  isTrailerUrl,
  playerUrlsForHost,
  searchCandidates,
  seasonEpisode,
  showEpisodesExpression,
  showIdFromUrl,
  showUrlsForId,
  slugId,
  titleMatches,
  typeSearchExpression,
  type Frontside,
  type FrontsideCard,
  type FrontsideDetail,
  type FrontsideEpisode,
} from './fmhyScrapeScripts';
import {
  getFrontsides,
  getSiteKnowledge,
  noteSiteListed,
  noteSiteOutcome,
  noteSiteSearch,
  noteTitleSite,
  orderForRetry,
  preferredSiteFor,
  profileFor,
} from './fmhySources';
import { resolveByApi } from './resolvers';
import { isMovieBoxUrl, movieBoxPlay, parseMovieBoxUrl } from './moviebox';

// How many frontsides to try on the device. Each one costs a page load plus render wait, so this is
// deliberately short: the remote extractor (when configured) walks the whole list instead.
// How many sites to try, and how many good ones to settle for. Three results is the goal, not three
// attempts: a site that times out or has no card should not cost a slot, so the search works down the
// list until it has three clean sources or runs out of candidates.
const SEARCH_RESULTS = 3;
const SEARCH_ATTEMPTS = 6;
// How many of a site's own matches to show once that site has qualified. Hiding its other cards was
// what left a search with two rows when one good site had five matches.
const CARDS_PER_ACCEPTED_SITE = 4;
// Upper bound on detail pages opened per search, so the whole list is still asked in reasonable time.
const MAX_DETAIL_PAGES = SEARCH_ATTEMPTS + CARDS_PER_ACCEPTED_SITE;
// How many other sites an episode is looked for on after its own player had nothing to give. Every
// ranked site is worth one look; the time budget below is what actually ends the hunt.
const ALTERNATIVE_SITES = 40;
const ALTERNATIVE_BUDGET_MS = 90000;

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type WebViewHandle = { injectJavaScript: (script: string) => void };

// A media request seen in the page: the stream URL itself plus the page that asked for it, because
// these CDNs refuse the request without a Referer from the site's own player.
type MediaHit = { url: string; page: string; hls: boolean };

// A stream the app can play with its own player, and the header the CDN insists on.
export type ResolvedStream = {
  url: string;
  headers: Record<string, string> | undefined;
  // The registry id behind the stream, so a refusal by the player can be recorded against it.
  providerId?: string;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/]+)/i);
  return m ? m[1] : url;
}

// The scheme and host of a URL, used as the Referer these player CDNs require.
function originOf(url: string): string {
  const m = url.match(/^(https?:\/\/[^/]+)/i);
  return m ? m[1] + '/' : '';
}

// True when both URLs belong to the same site, sub-domains included.
function sameSiteHost(a: string, b: string): boolean {
  const x = a.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
  const y = b.toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// Diagnostics for the phone. Turning a captured stream into native playback is the half of this
// feature a Playwright session cannot check, so every step that can fail says why, under one tag.
function log(message: string): void {
  console.log('[fmhy] ' + message);
}

// What the page's player actually asked for: the only evidence that a stream ever existed.
function describeMedia(media: MediaHit[]): string {
  if (media.length === 0) return 'no media request seen';
  return (
    media.length +
    ' media request(s): ' +
    media.map((m) => (m.hls ? 'hls ' : '') + m.url + (m.page ? ' from ' + m.page : '')).join(' | ')
  );
}

// Media the native player can open directly, as opposed to a page that has to be prepared first.
function isMediaFile(url: string): boolean {
  return /\.(mp4|m4v|webm|mov|m3u8|mpd)$/i.test(url.split(/[?#]/)[0]);
}

// Detail pages often have an empty <h1> but a usable <title> ("Red Dwarf — ArrowTV").
function titleOf(detail: FrontsideDetail | null, fallback: string): string {
  const own = (detail?.title ?? '').trim();
  if (own) return own;
  const doc = (detail?.docTitle ?? '').split(/\s+[|\u2013\u2014-]\s+/)[0].trim();
  return doc || fallback;
}

// Year text scraped from a heading can be anything ("Episodes"), so only a real year is kept.
function yearOf(value: string): string {
  const m = String(value ?? '').match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : '';
}

/**
 * Drives one hidden WebView. All operations are serialized through `run`, because the single browser
 * has to navigate between the search page and each detail page.
 */
class FmhyBridge {
  private handle: WebViewHandle | null = null;
  private attachWaiters: (() => void)[] = [];
  private readyWaiters: (() => void)[] = [];
  private loaded = false;
  private host = '';
  private pending = new Map<string, Pending<unknown>>();
  private loadWaiter: Pending<void> | null = null;
  private seq = 0;
  private queue: Promise<unknown> = Promise.resolve();
  // Media requests seen since the last navigation. The page scripts report them; see MEDIA_SCAN_JS.
  private media: MediaHit[] = [];

  clearMedia(): void {
    this.media = [];
  }

  /** Everything the current page has asked for, for the log. */
  seenMedia(): MediaHit[] {
    return this.media;
  }

  /**
   * The best stream URL captured so far: a playlist if one was seen, otherwise a plain file. A
   * trailer is never the stream: these pages autoplay one, and it is an ordinary media file. Hosts in
   * `avoidedStreamHosts` are skipped — a CDN that just answered 429 to the player will answer 429
   * again, so the next attempt wants a different one.
   */
  bestMedia(): MediaHit | null {
    const real = this.media.filter((m) => !isTrailerUrl(m.url) && !avoidedStreamHosts.has(hostOf(m.url)));
    return real.find((m) => m.hls) ?? real.find((m) => /\.mp4/i.test(m.url)) ?? real[0] ?? null;
  }

  /** Waits for a player to fetch its stream, which is the only moment the real URL is visible. */
  async waitForMedia(timeoutMs: number): Promise<MediaHit | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = this.bestMedia();
      if (hit) return hit;
      await sleep(500);
    }
    return this.bestMedia();
  }

  /**
   * Empties the hidden browser. A player left loaded there keeps running — and being heard — after
   * its stream has been handed to the app's own player.
   */
  async blank(): Promise<void> {
    try {
      await this.load('about:blank', 6000);
    } catch {
      // Already navigating somewhere else.
    }
  }

  attach(handle: WebViewHandle | null): void {
    this.handle = handle;
    if (!handle) return;
    const waiters = this.attachWaiters;
    this.attachWaiters = [];
    for (const wake of waiters) wake();
  }

  detach(handle: WebViewHandle | null): void {
    if (this.handle === handle) this.handle = null;
    this.rejectAll(new Error('the on-device browser was unmounted'));
  }

  /** True once the hidden WebView is mounted and can be driven. */
  isMounted(): boolean {
    return this.handle != null;
  }

  /**
   * Stops pop-up and redirect ads from taking the page over. These sites open ads through
   * `window.open` and through plain `location.href`s; the https ones that iOS resolves as universal
   * links are what launch the Amazon app. Sub-frames are always allowed so players keep working.
   */
  allowsNavigation(url: string): boolean {
    if (!url || url === 'about:blank') return true;
    // itms-apps:, intent:, market:, tel:, mailto: - iOS hands these to another app.
    if (!/^https?:/i.test(url)) return false;
    if (!this.host) return true;
    const m = url.match(/^https?:\/\/([^/?#]+)/i);
    if (!m) return false;
    const host = m[1].toLowerCase().replace(/^www\./, '');
    const current = this.host.toLowerCase().replace(/^www\./, '');
    return host === current || host.endsWith('.' + current) || current.endsWith('.' + host);
  }

  private async waitForHandle(timeoutMs = 8000): Promise<WebViewHandle> {
    if (this.handle) return this.handle;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the on-device browser is not mounted')), timeoutMs);
      this.attachWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (!this.handle) throw new Error('the on-device browser is not mounted');
    return this.handle;
  }

  /**
   * Injected scripts are dropped while the WebView is still loading its initial blank page, so
   * every job waits for the first onLoadEnd as well as for the mount.
   */
  private async waitForReady(timeoutMs = 10000): Promise<WebViewHandle> {
    const handle = await this.waitForHandle();
    if (!this.loaded) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('the on-device browser did not start')), timeoutMs);
        this.readyWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    // The screen may have unmounted while we waited for the first load.
    if (!this.handle) throw new Error('the on-device browser was unmounted');
    return handle;
  }

  /** Serializes jobs: the WebView cannot navigate two places at once. */
  run<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async load(url: string, timeoutMs = 25000): Promise<void> {
    const handle = await this.waitForReady();
    this.host = hostOf(url);
    this.media = [];
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.loadWaiter === waiter) this.loadWaiter = null;
        reject(new Error('timed out loading ' + hostOf(url)));
      }, timeoutMs);
      const waiter: Pending<void> = { resolve, reject, timer };
      this.loadWaiter = waiter;
      try {
        handle.injectJavaScript(`window.location.href = ${JSON.stringify(url)}; true;`);
      } catch (e) {
        this.loadWaiter = null;
        clearTimeout(timer);
        reject(new Error('could not navigate: ' + messageOf(e)));
      }
    });
  }

  /**
   * Evaluates `() => value` inside the loaded page and resolves with its return value. An expression
   * may return a promise — the season list is read with a same-origin `fetch`, which is the only way
   * to reach a site's JSON without a second navigation.
   */
  async evalInPage<T>(expression: string, timeoutMs = 8000): Promise<T> {
    const handle = await this.waitForReady();
    const id = 'f' + ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('the page did not answer'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        handle.injectJavaScript(
          `(function(){var id=${JSON.stringify(id)};` +
            `var send=function(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(o));}catch(e){}};` +
            `var fail=function(e){send({__fmhy:id,ok:false,error:String((e&&e.message)||e)});};` +
            `try{Promise.resolve().then(function(){return (${expression})();}).then(function(data){` +
            `send({__fmhy:id,ok:true,data:data});},fail);}catch(e){fail(e);}})();true;`,
        );
      } catch (e) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('could not run the page script: ' + messageOf(e)));
      }
    });
  }

  onLoadEnd(): void {
    this.loaded = true;
    const ready = this.readyWaiters;
    this.readyWaiters = [];
    for (const wake of ready) wake();
    const waiter = this.loadWaiter;
    if (!waiter) return;
    this.loadWaiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve();
  }

  onMessage(raw: string): void {
    let msg: { __fmhy?: string; __fmhyMedia?: MediaHit; ok?: boolean; data?: unknown; error?: string } | null = null;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const media = msg?.__fmhyMedia;
    if (media && typeof media.url === 'string') {
      if (this.media.length < 40 && !this.media.some((m) => m.url === media.url)) {
        this.media.push({ url: media.url, page: typeof media.page === 'string' ? media.page : '', hls: !!media.hls });
      }
      return;
    }
    const id = msg?.__fmhy;
    if (!id) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (msg && msg.ok) pending.resolve(msg.data);
    else pending.reject(new Error((msg && msg.error) || 'the page script failed'));
  }

  private rejectAll(error: Error): void {
    this.loaded = false;
    const ready = this.readyWaiters;
    this.readyWaiters = [];
    for (const wake of ready) wake();
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (this.loadWaiter) {
      clearTimeout(this.loadWaiter.timer);
      this.loadWaiter.reject(error);
      this.loadWaiter = null;
    }
  }
}

const bridge = new FmhyBridge();

// Stream hosts the app's own player has been refused by. They are skipped when a stream is read again,
// because a CDN that answered 429 (or 403) to one request answers the same to the next: the retry is
// only worth anything if it lands on a different provider.
const avoidedStreamHosts = new Set<string>();
export function avoidStreamHost(host: string): void {
  if (!host) return;
  avoidedStreamHosts.add(host.toLowerCase());
  if (avoidedStreamHosts.size > 8) {
    const first = avoidedStreamHosts.values().next().value;
    if (first) avoidedStreamHosts.delete(first);
  }
  log('not asking ' + host + ' again this session');
}

// Detail payloads keyed by the slug id the UI passes back to `loadFmhyItem`. The search already
// opened the page, so remembering the URLs avoids a second round trip (and a second Cloudflare pass).
const details = new Map<string, FrontsideDetail>();

const visibleRef: { current: ((v: boolean) => void) | null } = { current: null };
function showChallenge(v: boolean): void {
  visibleRef.current?.(v);
}

// True while a human check is waiting to be ticked. Scrolls the widget into view so the panel that
// appears shows the checkbox rather than the top of the site.
const CHALLENGE_JS = `() => {
  const token = document.querySelector('input[name="cf-turnstile-response"], input[name="cap-token"]');
  const filled = !!(token && String(token.value || '').length > 0);
  const widget = document.querySelector('.cf-turnstile, iframe[src*="challenges.cloudflare.com"], [id*="cf-turnstile"]');
  if (widget && !filled) { try { widget.scrollIntoView({ block: 'center' }); } catch (e) {} }
  return { widget: !!widget, filled };
}`;

// Waits until the person ticks the check (or gives up). Returns true when it was passed.
async function waitForHumanCheck(): Promise<boolean> {
  for (let i = 0; i < 90; i++) {
    try {
      const state = await bridge.evalInPage<{ widget: boolean; filled: boolean }>(CHALLENGE_JS, 3000);
      if (state && state.filled) return true;
      if (state && !state.widget) return true;
    } catch {
      // still navigating
    }
    await sleep(800);
  }
  return false;
}

/** Mount this once on any screen that can search the `fmhy` source. It renders nothing visible. */
export function FmhyWebViewHost() {
  const ref = useRef<WebViewHandle | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    visibleRef.current = setVisible;
    bridge.attach(ref.current);
    const handle = ref.current;
    return () => {
      visibleRef.current = null;
      bridge.detach(handle);
    };
  }, []);

  return (
    <View style={visible ? styles.panel : styles.hidden}>
      {visible ? (
        <View style={styles.panelBar}>
          <Text style={styles.panelText}>Confirm you are human</Text>
          <Text style={styles.panelClose} onPress={() => setVisible(false)}>
            Hide
          </Text>
        </View>
      ) : null}
      <WebView
      ref={(instance) => {
        ref.current = (instance as unknown as WebViewHandle) ?? null;
        bridge.attach(ref.current);
      }}
      style={visible ? styles.hostShown : styles.host}
      javaScriptEnabled
      domStorageEnabled
      originWhitelist={['*']}
      setSupportMultipleWindows={false}
      // The players behind these sites refuse to start without this, and a player that never starts
      // never asks for its stream.
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      // Desktop Chrome UA, matching the headless extractor: the frontsides serve their richer
      // result markup to it, and Cloudflare treats a bare app UA as a bot.
      userAgent="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
      // App schemes (itms-apps:, intent:, market:, tel:) are refused in every frame, since an ad
      // iframe can fire one just as well as the top frame. Cross-site top-frame navigation is
      // refused too; iframes on other hosts stay allowed so players keep working.
      onShouldStartLoadWithRequest={(req) => {
        if (req.url !== 'about:blank' && !/^https?:/i.test(req.url)) return false;
        return !req.isTopFrame || bridge.allowsNavigation(req.url);
      }}
      onLoadEnd={() => bridge.onLoadEnd()}
      // Watches resource timings in every frame so the stream URL the player fetches can be read
      // back. iOS injects into iframes too; on Android only the top frame is reached, which is why
      // the resolver re-opens an embed as the page itself.
      injectedJavaScriptBeforeContentLoaded={MEDIA_SCAN_JS}
      injectedJavaScriptBeforeContentLoadedForMainFrameOnly={false}
      injectedJavaScriptForMainFrameOnly={false}
      // No onError/onHttpError handler on purpose: Cloudflare serves its challenge with 403/503, and
      // rejecting the load there would abort before the challenge JS has a chance to run.
      onMessage={(event: WebViewMessageEvent) => bridge.onMessage(event.nativeEvent.data)}
      />
    </View>
  );
}

/** True when this build can search frontsides without the remote extractor. */
export function fmhyOnDeviceAvailable(): boolean {
  return bridge.isMounted();
}

async function waitForRender(timeoutMs = 10000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const state = await bridge.evalInPage<{ ready: boolean; challenge: boolean }>(READ_PAGE_STATE_JS, 4000);
      if (state && state.ready && !state.challenge) return true;
    } catch {
      // Page still navigating; try again.
    }
    await sleep(600);
  }
  return false;
}

/**
 * Reads result cards until one of them actually matches the query. This matters: the home page
 * renders its trending grid immediately, so returning the first non-empty read is what made
 * "red dwarf" come back as The Mentalist and Loki. The search results replace that grid a moment
 * later, once the SPA has applied ?q=.
 */
async function readCards(query: string, timeoutMs = 12000): Promise<FrontsideCard[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const found = await bridge.evalInPage<FrontsideCard[]>(READ_CARDS_JS, 5000);
      if (Array.isArray(found) && found.length > 0) {
        const hits = found.filter((c) => titleMatches(c.title, query));
        if (hits.length > 0) return hits;
      }
    } catch {
      // Not ready yet.
    }
    await sleep(700);
  }
  return [];
}

/**
 * Every episode of a show, not just the season its page happens to display. The list comes from the
 * site's own JSON, read from the page that is already open, so this costs one round trip and no
 * extra navigation. Returns [] for anything that is not a show (or a site that keeps no such API),
 * and then the page's own episode links are all there is.
 */
async function allEpisodes(pageUrl: string, shown: FrontsideEpisode[]): Promise<FrontsideEpisode[]> {
  const id = showIdFromUrl(pageUrl);
  if (!id) return [];
  // The site's own link shape is preserved by rewriting the season and episode of a link it did
  // show; a show whose page listed nothing uses the route these frontsides build episodes from.
  const template =
    shown[0]?.url ?? originOf(pageUrl).replace(/\/$/, '') + '/watch/tv/' + id + '?season=1&episode=1';
  const found = await bridge
    .evalInPage<FrontsideEpisode[]>(showEpisodesExpression(id, template), 15000)
    .catch(() => null);
  if (!Array.isArray(found) || found.length === 0) return [];
  log('season list gave ' + found.length + ' episodes for show ' + id);
  return found.filter((e) => e && typeof e.url === 'string' && /^https?:/i.test(e.url));
}

async function openCard(fs: Frontside, card: FrontsideCard): Promise<FrontsideDetail | null> {
  const pageUrl = detailUrl(fs, card.id);
  // Bounded, like the site's home page: a detail page that never arrives must not spend the site's
  // whole share of the search budget before the next site is asked.
  await bridge.load(pageUrl, 12000);
  if (!(await waitForRender(8000))) return null;
  // Detail pages carry a human check just as often as search pages do.
  await passChallengeIfNeeded();
  // Players mount lazily, so click a Play control a couple of times while polling.
  const deadline = Date.now() + 14000;
  let clicks = 0;
  while (Date.now() < deadline) {
    const detail = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000);
    if (detail) {
      // The id this page is about, for a generated poster and for looking the episode up elsewhere.
      detail.tmdbId = showIdFromUrl(pageUrl) ?? showIdFor(pageUrl) ?? undefined;
      // A trailer iframe is playable, so it would otherwise be offered as the film itself.
      const players = playerUrlsForHost(detail.urls, fs.domain).filter((u) => !isTrailerUrl(u));
      // When the player is an embed on another host, the frontside's own "/watch/…" page is just a
      // wrapper around it: offering both would list the same stream twice.
      const external = players.filter((u) => !sameSiteHost(hostOf(u), fs.domain));
      const usable = external.length > 0 ? external : players;
      const episodes = (Array.isArray(detail.episodes) ? detail.episodes : []).filter((e) => e.url && !isTrailerUrl(e.url));
      // A show's page lists one season. Taking the whole show from the site's own JSON is what stops
      // a 73-episode show from being offered as the 6 episodes of the season it opened on.
      if (episodes.length > 0) {
        const every = await allEpisodes(pageUrl, episodes);
        if (every.length > episodes.length) {
          return {
            urls: usable,
            episodes: every,
            title: titleOf(detail, card.title),
            year: yearOf(detail.year) || yearOf(card.year),
            thumb: detail.thumb || posterForId(detail.tmdbId ?? ''),
            source: detail.source || fs.domain,
          };
        }
        // No JSON to ask: step through every season the page advertises and keep what each one lists.
        // This is how a dropdown clone (comvie, hydrahd) gives up the whole show rather than one season.
        const whole = await everySeasonEpisodes(detail, episodes);
        if (whole.length > episodes.length) {
          return {
            urls: usable,
            episodes: whole,
            title: titleOf(detail, card.title),
            year: yearOf(detail.year) || yearOf(card.year),
            thumb: detail.thumb || posterForId(detail.tmdbId ?? ''),
            source: detail.source || fs.domain,
            complete: true,
          };
        }
      }
      // A show's page lists its episodes: that alone is a complete result, no embed needed. Whether it
      // is *complete* is judged against the seasons the page advertises, not by counting episodes.
      if (episodes.length > 0 || usable.length > 0) {
        let complete: boolean | undefined;
        if (episodes.length > 0) {
          const advertised = await bridge
            .evalInPage<{ seasons: number[]; lastSeason: number | null; lastEpisodes: number }>(READ_SEASONS_JS, 4000)
            .catch(() => null);
          complete = episodesCoverSeasons(
            episodes.map((e) => e.url),
            advertised,
          );
          log(
            'episodes cover ' +
              (complete ? 'all' : 'only part') +
              ' of the ' +
              (advertised?.seasons?.length ? advertised.seasons.length + ' advertised seasons' : 'advertised seasons'),
          );
        }
        return {
          urls: usable,
          episodes,
          title: titleOf(detail, card.title),
          year: yearOf(detail.year) || yearOf(card.year),
          thumb: detail.thumb || '',
          source: detail.source || fs.domain,
          complete,
        };
      }
    }
    if (clicks < 2) {
      clicks++;
      try {
        await bridge.evalInPage<boolean>(CLICK_PLAY_JS, 3000);
      } catch {
        // No play control on this page.
      }
      await sleep(1200);
      continue;
    }
    await sleep(700);
  }
  // Last resort: hand back the site's own page, which is prepared when it is played — unless the
  // site's own JSON still knows the show, in which case the page had simply not rendered its list
  // and one "Open on …" row would have hidden every episode the show has.
  const every = await allEpisodes(pageUrl, []).catch(() => [] as FrontsideEpisode[]);
  if (every.length > 0) {
    return {
      urls: [],
      episodes: every,
      title: card.title,
      year: yearOf(card.year),
      thumb: '',
      source: fs.domain,
    };
  }
  return {
    urls: [pageUrl],
    episodes: [],
    title: card.title,
    year: yearOf(card.year),
    thumb: '',
    source: fs.domain,
    page: true,
  };
}

/** The shape of the page in front of us, in the terms that decide how to search it. */
async function siteFingerprint(): Promise<string> {
  const fp = await bridge
    .evalInPage<{ framework: string; box: boolean; cards: boolean }>(READ_SITE_FINGERPRINT_JS, 4000)
    .catch(() => null);
  if (!fp) return '';
  return [fp.framework || '?', fp.box ? 'box' : 'nobox', fp.cards ? 'cards' : 'nocards'].join('+');
}

/**
 * Every season of a show, collected by selecting each one the page advertises and keeping the episode
 * links that appear. This is the only way a dropdown clone (comvie, hydrahd) gives up more than the
 * season it opened on — they render one season at a time and keep the rest behind a control.
 */
async function everySeasonEpisodes(detail: FrontsideDetail, known: FrontsideEpisode[]): Promise<FrontsideEpisode[]> {
  const advertised = await bridge
    .evalInPage<{ seasons: number[]; lastSeason: number | null; lastEpisodes: number }>(READ_SEASONS_JS, 4000)
    .catch(() => null);
  const seasons = (advertised?.seasons ?? []).filter((n) => Number.isFinite(n));
  if (seasons.length < 2) return known;
  const found: FrontsideEpisode[] = [...known];
  const seen = new Set(found.map((e) => e.url));
  let picked = 0;
  for (const season of seasons.slice(0, 15)) {
    const ok = await bridge.evalInPage<boolean>(selectSeasonExpression(season), 3000).catch(() => false);
    if (!ok) continue;
    picked++;
    await sleep(900);
    const page = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000).catch(() => null);
    for (const ep of page?.episodes ?? []) {
      if (!ep.url || seen.has(ep.url) || isTrailerUrl(ep.url)) continue;
      seen.add(ep.url);
      found.push(ep);
    }
  }
  if (picked > 0) {
    log('walked ' + picked + ' season(s) and found ' + found.length + ' episode(s)');
  }
  return found;
}

async function passChallengeIfNeeded(): Promise<void> {
  let state: { widget: boolean; filled: boolean } | null = null;
  try {
    state = await bridge.evalInPage(CHALLENGE_JS, 3000);
  } catch {
    return;
  }
  if (!state || !state.widget || state.filled) return;
  // Surface the browser just long enough for the person to tick the box, then hide it again.
  log('human check shown');
  showChallenge(true);
  const passed = await waitForHumanCheck();
  showChallenge(false);
  log('human check ' + (passed ? 'passed' : 'timed out'));
  if (passed) await waitForRender(8000);
}

/**
 * Whether a site's page actually covers the title: a show needs the whole episode list, not the one
 * season it happens to display, and a film needs one playable URL. `openCard` decides that from the
 * seasons the page advertises (`episodesCoverSeasons`); this is the fallback for a page that advertises
 * nothing.
 *
 * A page with no episodes at all is only complete for a *film*. Two sites that listed no episodes were
 * counted as complete sources for a show, which is how a search came back with "the whole of Red dwarf
 * (0 episodes)" and a player row that could not play anything.
 */
function coversEverything(detail: FrontsideDetail, kind: string | undefined, want: Want = 'any'): boolean {
  const episodes = (detail.episodes ?? []).filter((e) => e.url && !isTrailerUrl(e.url));
  // Asked for films: a series is not a film.
  if (want === 'movie' && episodes.length > 0) return false;
  if (episodes.length === 0) {
    // Asked for shows, or the source itself says this is one: no episodes means it cannot answer.
    if (want === 'show' || kind === 'show') return false;
    // A page with no episodes is only a *film* if the search asked for films. Under "anything" it is
    // not evidence of a match: those pages are what filled the three slots with sources that had a
    // player and nothing else, so they are kept as fallbacks instead (see the card loop).
    if (want === 'movie') return (detail.urls ?? []).some((u) => isMediaFile(u) || /^https?:\/\//i.test(u));
    return false;
  }
  if (want === 'movie') return false;
  if (typeof detail.complete === 'boolean') return detail.complete;
  const seasons = new Set<number>();
  for (const ep of episodes) {
    const se = seasonEpisode(ep.url);
    if (se.season != null) seasons.add(se.season);
  }
  // Several seasons listed, or enough episodes that the list cannot be a single-season page.
  return seasons.size >= 2 || episodes.length >= 8;
}

/**
 * Is this source cheap and complete enough to be worth using, for what was asked for? hydrahd is the
 * cautionary case: it lists every season, but shows no picture and needs a play overlay plus a server
 * menu before anything streams, which is more work than a source that plays on arrival. A source has to
 * be able to show the title.
 */
function worthUsing(
  detail: FrontsideDetail,
  hasPoster: boolean,
  kind: string | undefined,
  want: Want = 'any',
): boolean {
  return coversEverything(detail, kind, want) && hasPoster;
}

export async function searchFmhyOnDevice(
  query: string,
  limit = 5,
  signal?: AbortSignal,
  // Results as they arrive, so a card can be shown while the other sites are still being searched.
  onPartial?: (results: VideoResult[]) => void,
  // Shows, films, or whatever the sources have.
  want: Want = 'any',
): Promise<{ results: VideoResult[]; total: number; info: string }> {
  const q = query.trim();
  if (!q) return { results: [], total: 0, info: '' };
  if (!bridge.isMounted()) {
    return { results: [], total: 0, info: 'The on-device browser is not available on this screen.' };
  }

  // fmhy's curated list first, bundled fallback second. Cached for a day by fmhySources.
  const frontsides = await getFrontsides();
  // A site that keeps failing is moved to the back rather than dropped — but only if it has never
  // answered a search usefully. Playback trouble is not a reason to stop *searching* a site: hydrahd
  // lists every season and its player will not cooperate, which is exactly when you still want its
  // results.
  const knowledge = await getSiteKnowledge().catch(() => null);
  const costly = (domain: string): boolean => {
    const rec = knowledge?.stats[domain];
    if (!rec) return false;
    if ((rec.listed ?? 0) > 0) return false;
    const recent = Date.now() - rec.at < 30 * 60 * 1000;
    return recent && rec.bad >= 2 && rec.ok === 0;
  };
  const demoted = [...frontsides.filter((s) => !costly(s.domain)), ...frontsides.filter((s) => costly(s.domain))];
  const moved = demoted.findIndex((s) => costly(s.domain));
  if (moved >= 0) log('moved ' + demoted.slice(moved).filter((s) => costly(s.domain)).length + ' costly source(s) to the back');
  // A title searched before starts with the site that answered completely last time, so a repeat
  // search finishes on its first site instead of walking the list.
  const preferred = await preferredSiteFor(q).catch(() => null);
  // One site per family: hydrahd.app, .com and .info are the same site, and three slots given to them
  // is one site searched three times while the sites that might have answered are never asked.
  const distinct = onePerFamily(demoted);
  if (distinct.length < demoted.length) {
    log('collapsed ' + (demoted.length - distinct.length) + ' mirror(s) of the same site(s)');
  }
  const preferredHere = preferred && distinct.some((s) => s.domain === preferred) ? preferred : null;
  const ordered = preferredHere
    ? [...distinct].sort((a, b) => (b.domain === preferredHere ? 1 : 0) - (a.domain === preferredHere ? 1 : 0))
    : distinct;
  if (preferredHere) log('starting with ' + preferredHere + ', which had "' + q + '" before');

  return bridge.run(async () => {
    const results: VideoResult[] = [];
    const tried: string[] = [];
    // Cards from sites that did not qualify. Used only if nothing qualifies, so a thin search still
    // returns something instead of an empty list.
    const fallbacks: VideoResult[] = [];
    let opened = 0;
    // Sites that answered with something worth showing. The search stops at three of these, not at
    // three attempts: a site that fails costs nothing but its own slice.
    let clean = 0;
    // How much each result actually covers, so the listing with the most episodes can be returned first
    // and remembered for this title.
    const coverage = new Map<string, { episodes: number; domain: string; poster: boolean; whole: boolean }>();
    // Whole-search budget. It is generous on purpose: results are shown as each site answers, so this
    // is the time until the *last* card appears, not the wait for the first one.
    const deadline = Date.now() + 90000;
    const sites = ordered.slice(0, SEARCH_ATTEMPTS);

    for (let index = 0; index < sites.length; index++) {
      const fs = sites[index];
      if (signal?.aborted || results.length >= limit || opened >= MAX_DETAIL_PAGES) break;
      if (clean >= SEARCH_RESULTS) break;
      if (Date.now() > deadline) break;
      // One slow site must not consume the whole-search budget, or the sites after it are never asked:
      // each gets an even share of what is left, and never less than it needs to search and open a card.
      const sitesLeft = Math.max(1, sites.length - index);
      const share = Math.max(14000, Math.floor((deadline - Date.now()) / sitesLeft));
      const siteDeadline = Math.min(deadline, Date.now() + share);
      const left = () => Math.max(2000, siteDeadline - Date.now());

      // What this site is, and how it (or a site it looks like) was searchable before. Typing in the
      // box is the default because these SPAs usually ignore ?q=; a learned URL route is tried first
      // when that is what worked for this shape of site.
      let cards: FrontsideCard[] = [];
      let fingerprint = '';
      let typed = false;
      let learnedFamily = '';
      try {
        // A dead mirror must not eat this site's whole share of the budget: the default load timeout is
        // 25s, which is longer than the share the site is given.
        await bridge.load(`https://${fs.domain}/`, 12000);
        // Best effort: a page that never settles may still have a usable search box.
        await waitForRender(8000);
        await passChallengeIfNeeded();
        fingerprint = await siteFingerprint();
        const known = await profileFor(fs.domain, fingerprint);
        // Only worth a line when that shape gave this site a non-default recipe to start from.
        if (known.from && known.from !== fs.domain && known.search?.strategy === 'url') {
          log('this looks like ' + known.from + ' (' + fingerprint + ')');
        }

        const typedCards = async (): Promise<FrontsideCard[]> => {
          typed = await bridge.evalInPage<boolean>(typeSearchExpression(q), 4000);
          if (!typed) {
            // Search box hidden behind a magnifier button: open it and try once more.
            try {
              await bridge.evalInPage<boolean>(OPEN_SEARCH_JS, 3000);
            } catch {
              // No search affordance on this page.
            }
            await sleep(900);
            typed = await bridge.evalInPage<boolean>(typeSearchExpression(q), 4000);
          }
          if (!typed) return [];
          const hits = await readCards(q, Math.min(15000, left()));
          tried.push(fs.name + ': typed, ' + hits.length + ' match');
          return hits;
        };

        // URL routes first, in the family that worked before, when that is what this shape needs.
        if (known.search?.strategy === 'url') {
          for (const url of preferCandidateFamily(searchCandidates(fs, q), known.search.family)) {
            if (signal?.aborted || Date.now() > siteDeadline) break;
            try {
              await bridge.load(url);
              if (!(await waitForRender(Math.min(10000, left())))) continue;
              await passChallengeIfNeeded();
              const hits = await readCards(q, Math.min(8000, left()));
              tried.push(fs.name + ' url: ' + hits.length + ' match');
              if (hits.length > 0) {
                cards = hits;
                learnedFamily = candidateFamily(url);
                break;
              }
            } catch (e) {
              tried.push(fs.name + ': ' + messageOf(e));
            }
          }
          if (cards.length > 0) {
            // Re-opening the home page for the typing pass is wasted work when this already answered.
            await bridge.load(`https://${fs.domain}/`);
            await waitForRender(6000);
          }
        }

        if (cards.length === 0 && (known.search?.strategy ?? 'typed') === 'typed') {
          cards = await typedCards();
          if (cards.length > 0) {
            void noteSiteSearch(fs.domain, { fingerprint, search: { strategy: 'typed' } }).catch(() => {});
          } else if (!typed) {
            tried.push(fs.name + ': no search box');
          }
        }
      } catch (e) {
        tried.push(fs.name + ': ' + messageOf(e));
      }

      // 2) Fall back to the URL patterns when typing the box was not enough.
      if (cards.length === 0) {
        for (const url of preferCandidateFamily(searchCandidates(fs, q), undefined)) {
          if (signal?.aborted || Date.now() > siteDeadline) break;
          try {
            await bridge.load(url);
            if (!(await waitForRender(Math.min(10000, left())))) continue;
            await passChallengeIfNeeded();
            const hits = await readCards(q, Math.min(8000, left()));
            tried.push(fs.name + ' url: ' + hits.length + ' match');
            if (hits.length > 0) {
              cards = hits;
              learnedFamily = candidateFamily(url);
              break;
            }
          } catch (e) {
            tried.push(fs.name + ': ' + messageOf(e));
          }
        }
      }
      // Remember the route that answered, so this site — or the next domain built like it — starts
      // there. Only a URL route that worked is worth recording: "typed" is the default anyway.
      if (learnedFamily) {
        void noteSiteSearch(fs.domain, { fingerprint, search: { strategy: 'url', family: learnedFamily } }).catch(
          () => {},
        );
      }
      // Once a site has answered with something worth showing, everything else it listed for this
      // query is shown too: a site's own results belong together, and hiding four of its five matches
      // is what left a search with two rows. Sites that do not qualify contribute one card at most.
      let openedHere = 0;
      let acceptedHere = false;
      for (const card of cards) {
        if (signal?.aborted || opened >= MAX_DETAIL_PAGES) break;
        if (openedHere >= (acceptedHere ? CARDS_PER_ACCEPTED_SITE : 1)) break;
        if (Date.now() > deadline) break;
        openedHere++;
        opened++;
        try {
          const detail = await openCard(fs, card);
          if (!detail) continue;
          // A page with neither episodes nor a player is the last-resort fallback row ("Open on …").
          // It is not a result: tapping it can only fail, so it is not offered.
          if (detail.page && detail.episodes.length === 0) {
            tried.push(fs.name + ': nothing playable');
            continue;
          }
          const id = slugId(detail.title || card.title, q);
          if (results.some((r) => r.id === id)) continue;
          const poster = card.thumb || detail.thumb || posterForId(detail.tmdbId ?? '');
          const kind = card.kind === 'show' ? 'show' : card.kind === 'movie' ? 'movie' : undefined;
          const effective = kind ?? (detail.episodes.length > 0 ? 'show' : undefined);
          const whole = coversEverything(detail, effective, want);
          const result: VideoResult = {
            id,
            title: detail.title || card.title,
            year: detail.year || card.year || '',
            runtime: '',
            publicDomain: false,
            // The poster the site's own card showed: without it the row is blank.
            thumb: poster,
            kind: kind ?? (detail.episodes.length > 0 ? 'show' : undefined),
            // Grouped by this in the list, because the same title on two sites does not play the same.
            source: fs.name || fs.domain,
          };
          details.set(id, detail);
          coverage.set(id, { episodes: detail.episodes.length, domain: fs.domain, poster: !!poster, whole });
          // Only a site that qualified gets its cards shown; the rest are kept aside in case nothing
          // qualifies at all, so a thin search still offers something instead of nothing.
          const qualified = worthUsing(detail, !!poster, effective, want);
          if (qualified) {
            results.push(result);
            // Show it now rather than after the other sites have been asked.
            onPartial?.(results.slice());
            void noteSiteListed(fs.domain).catch(() => {});
            if (!acceptedHere) {
              clean++;
              acceptedHere = true;
              log(
                fs.domain +
                  ' lists the whole of "' +
                  q +
                  '" (' +
                  detail.episodes.length +
                  ' episodes' +
                  (poster ? ', with a picture' : ', no picture') +
                  ') - ' +
                  clean +
                  '/' +
                  SEARCH_RESULTS,
              );
            }
          } else {
            fallbacks.push(result);
            tried.push(fs.name + ': partial (' + detail.episodes.length + ' episodes)');
          }
        } catch (e) {
          tried.push(fs.name + ' detail: ' + messageOf(e));
        }
      }
      // Every site says what it did, so a search that comes back thin can be read from the log alone.
      log(
        fs.domain +
          ': ' +
          (cards.length > 0 ? cards.length + ' card(s)' : 'no cards') +
          ', ' +
          openedHere +
          ' opened, ' +
          (acceptedHere ? 'accepted' : 'not accepted'),
      );
    }

    // Complete-and-pictured sources first, then the most episodes, then the picture: the result the
    // screen shows first is the one worth opening, and the same one is remembered for this title.
    results.sort((a, b) => {
      const ca = coverage.get(a.id);
      const cb = coverage.get(b.id);
      const wa = ca?.whole && ca.poster ? 1 : 0;
      const wb = cb?.whole && cb.poster ? 1 : 0;
      return (
        wb - wa ||
        (cb?.episodes ?? 0) - (ca?.episodes ?? 0) ||
        (cb?.poster ? 1 : 0) - (ca?.poster ? 1 : 0)
      );
    });
    const best = results.find((r) => {
      const c = coverage.get(r.id);
      return c?.poster;
    });
    const bestInfo = best ? coverage.get(best.id) : undefined;
    if (best && bestInfo) {
      void noteTitleSite(q, bestInfo.domain).catch(() => {});
    }
    // Every card from a qualified site is kept (that is the point: four matches on one good site is
    // four results), but a runaway list is capped.
    const maxRows = SEARCH_RESULTS * CARDS_PER_ACCEPTED_SITE;
    if (results.length > maxRows) {
      for (const dropped of results.splice(maxRows)) details.delete(dropped.id);
    }
    // Nothing qualified: offer what the sites did list rather than an empty screen.
    if (results.length === 0 && fallbacks.length > 0) {
      results.push(...fallbacks.slice(0, SEARCH_RESULTS));
      log('nothing listed episodes; offering ' + results.length + ' film-like match(es) instead');
    }
    // One line that always says what happened, so a search that comes back thin can be read without
    // guessing which site was asked, what it answered, and why it did not count.
    const sources = Array.from(new Set(results.map((r) => r.source || '?')));
    log(
      'search done: ' +
        results.length +
        ' result(s)' +
        (sources.length ? ' from ' + sources.join(', ') : '') +
        ' after ' +
        opened +
        ' site(s)' +
        (tried.length ? ' | ' + tried.slice(0, 6).join(', ') : ''),
    );

    if (results.length === 0 && tried.length === 0) tried.push('no frontside could be loaded');
    return {
      results,
      total: results.length,
      info: results.length > 0 ? 'Searched "' + q + '" on ' + tried.join(', ') : 'Nothing found (' + tried.join(', ') + ').',
    };
  });
}

// Streams already read out of a page, so replaying an episode does not load the site again.
const resolvedStreams = new Map<string, ResolvedStream>();

// The player each page offered, remembered when it had nothing to give. Two frontsides that share a
// player share its backends, so the second is not worth opening: it answers exactly like the first.
const triedPlayers = new Map<string, string[]>();

/** Drops a remembered stream, so the next play reads a fresh one. */
export function forgetFmhyStream(pageUrl: string): void {
  resolvedStreams.delete(pageUrl);
}

/**
 * Turns a frontside player page into a stream the app's own player can open. This runs in the
 * hidden browser: the page is loaded, the person ticks a human check if the site asks for one, the
 * player is started, and the media request it makes is read back. Returns null when the site keeps
 * its stream where the DOM cannot see it, and the page is then shown in the in-app browser instead.
 */
export async function resolveFmhyStream(pageUrl: string): Promise<ResolvedStream | null> {
  const cached = resolvedStreams.get(pageUrl);
  if (cached) {
    log('reusing captured stream ' + cached.url);
    return cached;
  }
  // A catalogue episode. Its own API answers with a stream, but every `hakunaymatata` edge refuses that
  // URL — 426 with a referer, 429 without — from this machine and from the phone alike. So the resolvers
  // that serve the same catalogue from a different CDN are tried first: the TMDB id the item carries is
  // what makes them reachable, and the catalogue's own URL is the last resort.
  if (isMovieBoxUrl(pageUrl)) {
    const parts = parseMovieBoxUrl(pageUrl);
    const carried = /[?&]tmdb=(\d+)/i.exec(pageUrl);
    const tmdbId = carried ? carried[1] : '';
    if (parts && tmdbId) {
      const api = await resolveByApi(tmdbId, parts.season, parts.episode).catch(() => null);
      if (api) {
        const out: ResolvedStream = { url: api.url, headers: api.headers, providerId: api.providerId };
        log(
          'resolved via ' +
            api.provider +
            ' for tmdb ' +
            tmdbId +
            (api.durationSeconds ? ' (' + Math.round(api.durationSeconds / 60) + ' min)' : ''),
        );
        resolvedStreams.set(pageUrl, out);
        return out;
      }
      log('no catalogue provider answered for tmdb ' + tmdbId);
    }
    if (parts) {
      const stream = await movieBoxPlay(parts.subjectId, parts.detailPath, parts.season, parts.episode).catch(() => null);
      if (stream) {
        const out: ResolvedStream = { url: stream.url, headers: { Referer: 'https://movieboxhd.net/' } };
        log(
          'catalogue stream for S' +
            parts.season +
            ' E' +
            parts.episode +
            (stream.durationSeconds ? ' (' + Math.round(stream.durationSeconds / 60) + ' min)' : ''),
        );
        resolvedStreams.set(pageUrl, out);
        return out;
      }
      log('the catalogue listed no stream for that episode');
    }
  }
  // The providers that speak the catalogue itself need only the id and the episode: two plain requests,
  // no browser, and — the part that matters on the phone — no second fetch of the media. The CDN counts
  // requests, so a capture followed by the player's own fetch is what earns the 429.
  const id = showIdFor(pageUrl);
  const se = seasonEpisode(pageUrl);
  if (id && (se.season != null || se.episode == null)) {
    const api = await resolveByApi(id, se.season, se.episode).catch(() => null);
    if (api) {
      const out: ResolvedStream = { url: api.url, headers: api.headers, providerId: api.providerId };
      log(
        'resolved without a browser via ' +
          api.provider +
          (api.durationSeconds ? ' (it reports ' + Math.round(api.durationSeconds / 60) + ' min)' : ''),
      );
      resolvedStreams.set(pageUrl, out);
      return out;
    }
    log('no provider answered for id ' + id + '; falling back to the site');
  }
  if (!bridge.isMounted()) {
    log('no hidden browser mounted');
    return null;
  }
  return bridge.run(async () => {
    try {
      const hit = await captureStream(pageUrl);
      if (!hit) {
        log('gave up on ' + pageUrl);
        void noteSiteOutcome(hostOf(pageUrl), false).catch(() => {});
        return null;
      }
      const out: ResolvedStream = {
        url: hit.url,
        // Without a Referer from the player's own site these CDNs answer 403.
        headers: hit.page ? { Referer: originOf(hit.page) } : undefined,
      };
      log('stream ' + out.url + (out.headers ? ' (referer ' + out.headers.Referer + ')' : ' (no referer)'));
      resolvedStreams.set(pageUrl, out);
      // Learn this site's own episode route: the page that just played, with this show's id and this
      // episode's numbers replaced, is how the same site plays any episode without being searched.
      const showId = showIdFromUrl(pageUrl);
      if (showId) {
        const se = seasonEpisode(pageUrl);
        void noteSiteOutcome(hostOf(pageUrl), true, episodeTemplate(pageUrl, showId, se.season, se.episode)).catch(
          () => {},
        );
      }
      return out;
    } catch (e) {
      log('capture failed on ' + pageUrl + ': ' + messageOf(e));
      return null;
    } finally {
      // The page's own player is not needed any more, and leaving it running would be heard.
      await bridge.blank();
    }
  });
}

// The player pages an attempt opened. A site can carry no show id at all (hydrahd has none in its HTML)
// and still embed a provider whose URL has one — 1src.org/embed/tv/326/1/6 — which is enough to send the
// search for another source after the site's own player fails.
const providerUrls = new Map<string, string[]>();
function noteProvider(pageUrl: string, url: string): void {
  if (!pageUrl || !url) return;
  const list = providerUrls.get(pageUrl) ?? [];
  if (!list.includes(url)) list.push(url);
  if (list.length > 6) list.shift();
  providerUrls.set(pageUrl, list);
}

// The show id for a page: its own URL first, then any provider it embedded.
function showIdFor(pageUrl: string): string | null {
  const own = showIdFromUrl(pageUrl);
  if (own) return own;
  for (const url of providerUrls.get(pageUrl) ?? []) {
    const found = showIdFromUrl(url);
    if (found) return found;
  }
  return null;
}

/**
 * The same episode from a different frontside. When a site's player says it has no working sources,
 * that episode does not exist on that site at all — and its own page, which is the in-app browser
 * fallback, is just as empty. The only useful move is another site.
 *
 * Nothing is searched: these frontsides address a show by its TMDB id, so the show is opened there
 * directly. A site whose player is the one that just failed is skipped before its embed is opened,
 * because a shared player means shared backends and the same answer.
 */
export type AlternativeStream = { stream: ResolvedStream; pageUrl: string; site: string };
// What the hunt did, so the screen can say "checked these sites" instead of a vague failure.
export type AlternativeSearch = { found: AlternativeStream | null; tried: string[] };

export async function resolveFmhyStreamElsewhere(
  failedPageUrl: string,
  want: { title: string; season: number | null; episode: number | null },
  stopped?: () => boolean,
  onProgress?: (what: string) => void,
): Promise<AlternativeSearch> {
  const tried: string[] = [];
  const give_up = (why: string): AlternativeSearch => {
    log(why);
    return { found: null, tried };
  };
  // Its own URL, or a provider it embedded: hydrahd's pages carry no id but open 1src.org/embed/tv/326/…
  const id = showIdFor(failedPageUrl);
  if (!id) return give_up('no show id for ' + failedPageUrl + ', nothing else to try');
  if (!bridge.isMounted()) return give_up('no hidden browser mounted');
  const avoid = triedPlayers.get(failedPageUrl) ?? [];
  const frontsides = await getFrontsides();
  const knowledge = await getSiteKnowledge();
  const here = hostOf(failedPageUrl);
  // Search keeps its own order (how well a site's results render); a retry wants the sites that have
  // actually played before.
  const candidates = orderForRetry(frontsides.filter((fs) => !sameSiteHost(fs.domain, here)), knowledge).slice(
    0,
    ALTERNATIVE_SITES,
  );
  if (candidates.length === 0) return give_up('no other site to try');
  const season = want.season;
  const episode = want.episode;

  return bridge.run(async () => {
    // A person is waiting, so the whole hunt is bounded; the page they asked for already failed.
    const deadline = Date.now() + ALTERNATIVE_BUDGET_MS;
    // Eight names is enough to see the order; the rest are noise in a phone log.
    log(
      'looking for show ' +
        id +
        ' on ' +
        candidates.slice(0, 8).map((c) => c.domain).join(', ') +
        (candidates.length > 8 ? ' and ' + (candidates.length - 8) + ' more' : ''),
    );
    const out_of_time = (): boolean => {
      if (stopped?.()) {
        log('the person moved on; abandoning the search for another site');
        return true;
      }
      if (Date.now() > deadline) {
        log('out of time looking for another site');
        return true;
      }
      return false;
    };
    const worked = (fs: Frontside, pageUrl: string, hit: MediaHit): AlternativeSearch => {
      const stream: ResolvedStream = {
        url: hit.url,
        headers: hit.page ? { Referer: originOf(hit.page) } : undefined,
      };
      // Remembered under both pages, so replaying this episode goes straight to the site that can
      // play it instead of failing over again on the original one.
      resolvedStreams.set(pageUrl, stream);
      resolvedStreams.set(failedPageUrl, stream);
      if (season != null && episode != null) {
        void noteSiteOutcome(fs.domain, true, episodeTemplate(pageUrl, id, season, episode)).catch(() => {});
      }
      log(fs.domain + ' played it: ' + stream.url);
      return { found: { stream, pageUrl, site: fs.domain }, tried };
    };

    // Pass 0: the players the aggregators embed, which take only a TMDB id, a season and an episode.
    // This is where the episode no aggregator could play was found, so it runs before any site is
    // opened: one page load each, no search, no detail page, no episode list.
    if (season != null && episode != null) {
      const providers = PROVIDER_TEMPLATES.map((template, i) => {
        const host = hostOf(applyEpisodeTemplate(template, id, season, episode));
        const rec = knowledge.stats[host];
        return { template, host, i, score: rec ? rec.ok * 10 - rec.bad * 3 : 0 };
      }).sort((a, b) => b.score - a.score || a.i - b.i);
      for (const provider of providers) {
        if (out_of_time()) break;
        const url = applyEpisodeTemplate(provider.template, id, season, episode);
        onProgress?.('Trying ' + provider.host + '…');
        log('provider ' + url);
        const hit = await captureStream(url, avoid).catch(() => null);
        if (!tried.includes(provider.host)) tried.push(provider.host);
        if (hit) {
          return worked({ name: provider.host, domain: provider.host, searchPath: '/search/?q=' }, url, hit);
        }
        log(provider.host + ': the provider had nothing');
        void noteSiteOutcome(provider.host, false).catch(() => {});
      }
    }

    // Pass 1: a route shape this site has played before — one page load, no search, no episode list.
    // This is what lets a site that worked last week work now without rediscovering how it works.
    if (season != null && episode != null) {
      for (const fs of candidates) {
        if (out_of_time()) break;
        const template = knowledge.templates[fs.domain];
        if (!template) continue;
        tried.push(fs.domain);
        onProgress?.('Trying ' + fs.name + '…');
        const url = applyEpisodeTemplate(template, id, season, episode);
        log(fs.domain + ': trying its known route ' + url);
        const hit = await captureStream(url, avoid).catch(() => null);
        if (hit) return worked(fs, url, hit);
        log(fs.domain + ': its known route had nothing');
      }
    }

    // Pass 2: the show page, then whatever episode links that page offers.
    for (const fs of candidates) {
      if (out_of_time()) break;
      if (!tried.includes(fs.domain)) {
        tried.push(fs.domain);
        onProgress?.('Trying ' + fs.name + '…');
      }
      for (const url of showUrlsForId(fs, id)) {
        if (Date.now() > deadline || stopped?.()) break;
        try {
          // A site that does not have this show is not worth more than a few seconds of the wait.
          await bridge.load(url, 10000);
          // These sites answer a fresh browser with a human check as often as not. The search path
          // passes it, so this one has to as well — skipping it here made every site look empty.
          if (!(await waitForRender(6000))) {
            await passChallengeIfNeeded();
            if (!(await waitForRender(5000))) {
              log(fs.domain + ': page never settled, giving up on it');
              break;
            }
          }
          const detail = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000).catch(() => null);
          if (!detail) {
            log(fs.domain + ': ' + url + ' gave nothing readable');
            continue;
          }
          const heading = (detail.title || detail.docTitle || '').replace(/\s+/g, ' ').trim();
          // These frontsides answer an unknown id with their own 404 page rather than a redirect, and
          // that is a reason to try their other show route, not to give up on the site.
          if (/^(404\b|not found|this page)/i.test(heading)) {
            log(fs.domain + ': no show page at ' + url + ' ("' + heading.slice(0, 40) + '")');
            continue;
          }
          if (want.title && !titleMatches(titleOf(detail, ''), want.title)) {
            // A real page with another heading means the site answers this route with something that
            // is not shows at all; its other route answers the same way.
            log(fs.domain + ': opened "' + heading.slice(0, 40) + '", not "' + want.title + '"');
            break;
          }
          const episodes = (Array.isArray(detail.episodes) ? detail.episodes : []).filter((e) => e.url);
          const byEpisode =
            want.season != null && want.episode != null
              ? episodes.find((e) => {
                  const se = seasonEpisode(e.url);
                  return se.season === want.season && se.episode === want.episode;
                })
              : null;
          // Unknown episode numbers are not a reason to give up: the row that failed may have been a
          // bare player page, and then the site's own first episode (or player) is the thing to try.
          const fallbackTarget =
            episodes[0]?.url ??
            (detail.urls ?? []).find((u) => !isMediaFile(u) && !isTrailerUrl(u)) ??
            (detail.urls ?? [])[0];
          const target = byEpisode?.url ?? (want.season == null || want.episode == null ? fallbackTarget : undefined);
          if (!target) {
            log(
              want.season != null && want.episode != null
                ? fs.domain + ': has the show but not S' + want.season + ' E' + want.episode
                : fs.domain + ': has the show but nothing to open',
            );
            break;
          }
          log(fs.domain + ' has it at ' + target);
          const hit = await captureStream(target, avoid);
          if (!hit) {
            log(fs.domain + ': its player had nothing either');
            void noteSiteOutcome(fs.domain, false).catch(() => {});
            break;
          }
          return worked(fs, target, hit);
        } catch (e) {
          log(fs.domain + ' could not be tried: ' + messageOf(e));
        }
      }
      void noteSiteOutcome(fs.domain, false).catch(() => {});
    }
    return give_up('no other site has show ' + id);
  });
}

/**
 * The stream is only ever visible as a request, and a request is only visible from the frame that
 * makes it. These players sit in a cross-origin iframe, and React Native WebView gives its message
 * bridge to the main frame only — so the reliable move is to open that iframe as the page itself.
 */
async function captureStream(pageUrl: string, avoidHosts: string[] = []): Promise<MediaHit | null> {
  log('opening ' + pageUrl);
  await bridge.load(pageUrl);
  if (!(await waitForRender(12000))) {
    log('page never settled: ' + pageUrl + ' (' + describeMedia(bridge.seenMedia()) + ')');
    return null;
  }
  await passChallengeIfNeeded();
  // Some frontsides play straight in their own page, which is the cheap case.
  const direct = await bridge.waitForMedia(2500);
  if (direct) {
    log('stream played in the page itself');
    return direct;
  }

  const detail = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000).catch(() => null);
  const offered = (detail?.urls ?? []).filter((u) => u !== pageUrl && !isMediaFile(u));
  const frame = offered.find((u) => !isTrailerUrl(u));
  if (frame) {
    // Remembered so a second site sharing this player is not tried: same player, same backends.
    triedPlayers.set(pageUrl, [hostOf(frame)]);
    noteProvider(pageUrl, frame);
    if (avoidHosts.some((a) => sameSiteHost(hostOf(frame), a))) {
      log('it offers ' + frame + ', a player that just had nothing; not opening it');
      return null;
    }
  }
  log(
    'no stream in the page; it offers ' +
      (offered.length > 0 ? offered.join(' ') : 'no player embed') +
      (frame ? '; opening ' + frame : ''),
  );
  if (frame) {
    await bridge.load(frame);
    await passChallengeIfNeeded();
    const hit = await bridge.waitForMedia(12000);
    if (hit) {
      log('stream played in the embed');
      return hit;
    }
    log('embed stayed silent (' + describeMedia(bridge.seenMedia()) + ')');
    // These players show "No working sources found" with a Retry button when every backend refused
    // in the same window, and their backends are load-balanced, so a retry is worth more than the
    // wrapper page: log what the player said, then ask it again.
    const state = await bridge.evalInPage<{ text?: string }>(READ_PAGE_STATE_JS, 4000).catch(() => null);
    const said = (state?.text ?? '').replace(/\s+/g, ' ').trim();
    if (said) log('the player says: ' + said.slice(0, 160));
    if (await bridge.evalInPage<boolean>(RETRY_PLAYER_JS, 3000).catch(() => false)) {
      log('asked the player to retry its sources');
      const again = await bridge.waitForMedia(10000);
      if (again) {
        log('stream played after a retry');
        return again;
      }
    }
    // The embed would not start on its own: go back to the page that wraps it.
    log('back to the wrapper page');
    await bridge.load(pageUrl);
    if (!(await waitForRender(8000))) {
      log('wrapper page did not come back: ' + pageUrl);
      return null;
    }
  }
  // Some pages only mount the player once their Play control is used. This comes last because a
  // click can also navigate away from the episode that was chosen.
  try {
    await bridge.evalInPage<boolean>(CLICK_PLAY_JS, 3000);
  } catch {
    // No play control on this page.
  }
  const last = await bridge.waitForMedia(8000);
  if (last) {
    log('stream played after using the play control');
    return last;
  }

  // The click may have mounted a player that was not in the DOM before it — hydrahd's is exactly this:
  // the page has no iframe until the overlay is pressed, and the iframe it then adds is the provider.
  // Re-read the page and follow whatever appeared.
  const afterClick = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000).catch(() => null);
  const mounted = (afterClick?.urls ?? []).find(
    (u) =>
      u !== pageUrl &&
      u !== frame &&
      !isMediaFile(u) &&
      !isTrailerUrl(u) &&
      !avoidHosts.some((a) => sameSiteHost(hostOf(u), a)),
  );
  if (mounted) {
    log('the play control mounted ' + mounted + '; opening it');
    noteProvider(pageUrl, mounted);
    await bridge.load(mounted);
    let hit = await bridge.waitForMedia(10000);
    if (!hit) {
      // Many of these players still need a press of their own play button before they fetch anything.
      // That is the "extra click": it happens here, inside the hidden browser, so the person is never
      // handed the site to do it themselves.
      const pressed = await bridge.evalInPage<boolean>(CLICK_PLAY_JS, 3000).catch(() => false);
      if (pressed) {
        log('pressed the player own play control; waiting for it');
        hit = await bridge.waitForMedia(9000);
      }
    }
    if (hit) {
      log('stream played in the mounted player');
      return hit;
    }
    log('the mounted player had nothing');
  }

  // The player may be holding its alternatives behind a menu. A dead first server is otherwise
  // indistinguishable from a site with nothing, which is the mistake this loop exists to stop. Every
  // option is tried, in order, and the sweep ends the moment one of them serves — no further searching
  // after a working source is found. The menu is built after it is opened, so the read waits, and
  // re-reads once if it came back with a single entry (that is the button, not the list).
  await bridge.evalInPage<boolean>(OPEN_SERVERS_JS, 3000).catch(() => false);
  await sleep(900);
  let servers = await bridge.evalInPage<string[]>(READ_SERVERS_JS, 4000).catch(() => [] as string[]);
  if (servers.length <= 1) {
    await sleep(1200);
    const more = await bridge.evalInPage<string[]>(READ_SERVERS_JS, 4000).catch(() => [] as string[]);
    if (more.length > servers.length) servers = more;
  }
  if (servers.length > 0) {
    log('servers offered: ' + servers.join(', '));
    const sweepDeadline = Date.now() + 30000;
    for (const name of servers.slice(0, 12)) {
      if (Date.now() > sweepDeadline) {
        log('out of time on the server list');
        break;
      }
      const picked = await bridge.evalInPage<boolean>(pickServerExpression(name), 3000).catch(() => false);
      if (!picked) continue;
      const hit = await bridge.waitForMedia(6000);
      if (hit) {
        log('stream played on server "' + name + '"');
        return hit;
      }
      log('server "' + name + '" had nothing');
    }
  }
  log('no stream anywhere: ' + describeMedia(bridge.seenMedia()));
  return null;
}

export async function loadFmhyItemOnDevice(id: string): Promise<VideoItem> {
  let detail = details.get(id);
  if (!detail) {
    // The id is a slug of the title, so searching for it again finds the same page. The fresh card
    // can slug to a slightly different id, so fall back to whatever id that search produced.
    const fresh = await searchFmhyOnDevice(id, 1);
    const freshId = fresh.results[0]?.id;
    detail = details.get(id) ?? (freshId ? details.get(freshId) : undefined);
  }
  if (!detail || (detail.urls.length === 0 && detail.episodes.length === 0)) {
    throw new Error('frontsideo returned nothing playable for this result.');
  }

  const episodes: Episode[] = [];
  const add = (ep: Episode) => {
    if (episodes.some((e) => e.url === ep.url)) return;
    episodes.push({ ...ep, key: 'fmhy:' + id + ':' + episodes.length });
  };

  // 1) One row per episode of a show. `needsStream` marks a player page that has to be turned into
  //    a stream before the app's own player can open it.
  for (const ep of detail.episodes) {
    const se = seasonEpisode(ep.url);
    add({
      key: '',
      itemId: id,
      file: ep.url,
      title: ep.title || (se.episode != null ? 'Episode ' + se.episode : 'Episode'),
      season: se.season,
      episode: se.episode,
      url: ep.url,
      size: null,
      seconds: null,
      needsStream: true,
    });
  }
  // 2) Whatever else the page offers: a real media file plays as it is, an embed is prepared the
  //    same way an episode is.
  detail.urls.forEach((url, i) => {
    add({
      key: '',
      itemId: id,
      file: detail.page ? detail.title || id : url,
      title: detail.page ? 'Open on ' + detail.source : episodeLabel(url, i),
      season: null,
      episode: null,
      url,
      size: null,
      seconds: null,
      needsStream: !isMediaFile(url),
    });
  });

  return {
    id,
    title: detail.title || id,
    year: yearOf(detail.year),
    description:
      'From frontsideo "' +
      detail.source +
      '" (' +
      (classifyProvider(detail.urls) ?? 'link') +
      '). The hidden browser only appears if the site asks for a human check.',
    publicDomain: false,
    // The picture the listing showed, or one generated from the show's id, so the item screen is not a
    // bare title.
    thumb: detail.thumb || posterForId(detail.tmdbId ?? '', episodes.length > 0 ? 'show' : 'movie'),
    episodes,
  };
}

const styles = StyleSheet.create({
  hidden: { position: 'absolute', width: 0, height: 0, opacity: 0 },
  panel: { position: 'absolute', left: 0, right: 0, bottom: 0, height: '55%', backgroundColor: '#000' },
  panelBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: '#111' },
  panelText: { color: '#fff', fontWeight: '700' },
  panelClose: { color: '#fff', fontWeight: '600' },
  // Zero-sized but still mounted: WKWebView/Android WebView refuse to run scripts while hidden with
  // display:none, so this stays laid out at 0x0 with no opacity.
  host: { position: 'absolute', width: 0, height: 0, opacity: 0 },
  // While the person is being asked to tick a check, the browser has to be big enough to show it.
  hostShown: { flex: 1, backgroundColor: '#000' },
});

