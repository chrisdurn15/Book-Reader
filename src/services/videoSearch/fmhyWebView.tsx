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

import type { Episode, VideoItem, VideoResult } from '../archiveVideo';
import {
  CLICK_PLAY_JS,
  OPEN_SEARCH_JS,
  READ_CARDS_JS,
  READ_DETAIL_JS,
  READ_PAGE_STATE_JS,
  classifyProvider,
  detailUrl,
  episodeLabel,
  playerUrlsForHost,
  searchCandidates,
  slugId,
  titleMatches,
  typeSearchExpression,
  type Frontside,
  type FrontsideCard,
  type FrontsideDetail,
} from './fmhyScrapeScripts';
import { getFrontsides } from './fmhySources';

// How many frontsides to try on the device. Each one costs a page load plus render wait, so this is
// deliberately short: the remote extractor (when configured) walks the whole list instead.
const DEVICE_FRONTSIDES = 3;
// Upper bound on detail pages opened per search, so a slow site cannot hold the UI hostage.
const MAX_DETAIL_PAGES = 3;

type Pending<T> = {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type WebViewHandle = { injectJavaScript: (script: string) => void };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/]+)/i);
  return m ? m[1] : url;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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

  /** Evaluates `() => value` inside the loaded page and resolves with its return value. */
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
            `try{send({__fmhy:id,ok:true,data:(${expression})()});}` +
            `catch(e){send({__fmhy:id,ok:false,error:String((e&&e.message)||e)});}})();true;`,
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
    let msg: { __fmhy?: string; ok?: boolean; data?: unknown; error?: string } | null = null;
    try {
      msg = JSON.parse(raw);
    } catch {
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
      style={styles.host}
      javaScriptEnabled
      domStorageEnabled
      originWhitelist={['*']}
      setSupportMultipleWindows={false}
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

async function openCard(fs: Frontside, card: FrontsideCard): Promise<FrontsideDetail | null> {
  const pageUrl = detailUrl(fs, card.id);
  await bridge.load(pageUrl);
  if (!(await waitForRender(8000))) return null;
  // Players mount lazily, so click a Play control a couple of times while polling.
  const deadline = Date.now() + 14000;
  let clicks = 0;
  while (Date.now() < deadline) {
    const detail = await bridge.evalInPage<FrontsideDetail>(READ_DETAIL_JS, 5000);
    const urls = playerUrlsForHost(detail?.urls, fs.domain);
    if (urls.length > 0) {
      return {
        urls,
        title: detail.title || card.title,
        year: detail.year || card.year || '',
        thumb: detail.thumb || '',
        source: detail.source || fs.domain,
      };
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
  // Last resort: hand back the site's own movie page. It opens in the in-app browser, where the
  // site's player does work even when its embed URL cannot be read out of the DOM.
  return { urls: [pageUrl], title: card.title, year: card.year || '', thumb: '', source: fs.domain, page: true };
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
  showChallenge(true);
  const passed = await waitForHumanCheck();
  showChallenge(false);
  if (passed) await waitForRender(8000);
}

export async function searchFmhyOnDevice(
  query: string,
  limit = 5,
  signal?: AbortSignal,
): Promise<{ results: VideoResult[]; total: number; info: string }> {
  const q = query.trim();
  if (!q) return { results: [], total: 0, info: '' };
  if (!bridge.isMounted()) {
    return { results: [], total: 0, info: 'The on-device browser is not available on this screen.' };
  }

  // fmhy's curated list first, bundled fallback second. Cached for a day by fmhySources.
  const frontsides = await getFrontsides();

  return bridge.run(async () => {
    const results: VideoResult[] = [];
    const tried: string[] = [];
    let opened = 0;
    // Whole-search budget: typing into a box plus three URL patterns per site can add up.
    const deadline = Date.now() + 60000;

    for (const fs of frontsides.slice(0, DEVICE_FRONTSIDES)) {
      if (signal?.aborted || results.length >= limit || opened >= MAX_DETAIL_PAGES) break;
      if (Date.now() > deadline) break;

      // 1) Always drive the site's own search box first. Most of these SPAs ignore ?q= and only run
      //    a search when the input is used, which is why URL-only searching found nothing.
      let cards: FrontsideCard[] = [];
      try {
        await bridge.load(`https://${fs.domain}/`);
        // Best effort: a page that never settles may still have a usable search box.
        await waitForRender(8000);
        await passChallengeIfNeeded();
        let typed = await bridge.evalInPage<boolean>(typeSearchExpression(q), 4000);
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
        if (typed) {
          const hits = await readCards(q, 15000);
          tried.push(fs.name + ': typed, ' + hits.length + ' match');
          if (hits.length > 0) cards = hits;
        } else {
          tried.push(fs.name + ': no search box');
        }
      } catch (e) {
        tried.push(fs.name + ': ' + messageOf(e));
      }

      // 2) Fall back to the URL patterns when typing the box was not enough.
      if (cards.length === 0) {
        for (const url of searchCandidates(fs, q)) {
          if (signal?.aborted || Date.now() > deadline) break;
          try {
            await bridge.load(url);
            if (!(await waitForRender())) continue;
            await passChallengeIfNeeded();
            const hits = await readCards(q, 8000);
            tried.push(fs.name + ' url: ' + hits.length + ' match');
            if (hits.length > 0) {
              cards = hits;
              break;
            }
          } catch (e) {
            tried.push(fs.name + ': ' + messageOf(e));
          }
        }
      }
      for (const card of cards) {
        if (signal?.aborted || results.length >= limit || opened >= MAX_DETAIL_PAGES) break;
        if (Date.now() > deadline) break;
        opened++;
        try {
          const detail = await openCard(fs, card);
          if (!detail) continue;
          const id = slugId(detail.title || card.title, q);
          if (results.some((r) => r.id === id)) continue;
          details.set(id, detail);
          results.push({
            id,
            title: detail.title || card.title,
            year: detail.year || card.year || '',
            runtime: '',
            publicDomain: false,
            thumb: detail.thumb || '',
          });
        } catch (e) {
          tried.push(fs.name + ' detail: ' + messageOf(e));
        }
      }
    }

    if (results.length === 0 && tried.length === 0) tried.push('no frontside could be loaded');
    return {
      results,
      total: results.length,
      info: results.length > 0 ? 'Searched "' + q + '" on ' + tried.join(', ') : 'Nothing found (' + tried.join(', ') + ').',
    };
  });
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
  if (!detail || detail.urls.length === 0) throw new Error('frontsideo returned no playable URLs for this result.');

  const episodes: Episode[] = detail.urls.map((url, i) => ({
    key: 'fmhy:' + id + ':' + i,
    itemId: id,
    file: detail.title || id,
    title: detail.page ? 'Open on ' + detail.source : episodeLabel(url, i),
    season: null,
    episode: null,
    url,
    size: null,
    seconds: null,
  }));

  return {
    id,
    title: detail.title || id,
    year: detail.year,
    description: 'From frontsideo "' + detail.source + '" (' + (classifyProvider(detail.urls) ?? 'link') + ').',
    publicDomain: false,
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
});
