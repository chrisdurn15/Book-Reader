// The embed player: a site's own player page, driven inside the app.
//
// This is the fallback for a source that only works as a browser page rather than as a stream URL. It owns
// the three things that were expensive to get right, so that none of them has to be rediscovered:
//
//   1. **The probe.** An injected script answers "is a <video> actually running?" — because a player page
//      that renders is not a player page that plays. Same-origin players expose their <video>; embeds put it
//      in a cross-origin iframe, so frame count and page text are the fallback signals.
//   2. **The captcha await-and-resume loop.** A Turnstile widget is not a stalled source: the clock is
//      paused, the person is asked to tick the check, and playback resumes by itself when the token appears.
//   3. **Server cycling.** When a source's own player reports "no sources / unavailable", the next source in
//      the list is tried instead of giving up.
//
// It is dormant today — the API resolvers give us stream URLs directly, so nothing sets a page URL — but it
// is kept as a working component rather than deleted, because rebuilding the probe protocol and the
// verification loop later would cost far more than this file does.

import { useEffect, useRef, useState, type ElementRef } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

export type PlayerProbe = {
  video: boolean;
  playing: boolean;
  ready: number;
  frames: number;
  text: string;
  needsVerify: boolean;
  verified: boolean;
};

// Runs inside the page. A same-origin player exposes its <video>, which is the real signal. Embed providers
// put the video in a cross-origin iframe we cannot inspect, so `frames` is all we get for those.
// `needsVerify` spots a Cloudflare Turnstile / captcha token that the person still has to tick.
const PLAYER_PROBE_JS = `() => {
  const vids = Array.from(document.querySelectorAll('video'));
  const playing = vids.some((v) => !v.paused && v.currentTime > 0.25);
  const ready = vids.reduce((n, v) => Math.max(n, v.readyState | 0), 0);
  const text = (document.body ? document.body.innerText : '').slice(0, 600).toLowerCase();
  const token = document.querySelector('input[name="cf-turnstile-response"], input[name="cap-token"]');
  const verified = !!(token && String(token.value || '').length > 0);
  const widget = verified ? null : document.querySelector(
    'iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [id*="cf-turnstile"], input[name="cf-turnstile-response"], input[name="cap-token"]'
  );
  return {
    video: vids.length > 0, playing, ready, frames: document.querySelectorAll('iframe').length, text,
    needsVerify: !!widget, verified,
  };
}`;

// How long a source gets before it is treated as stuck. Embeds we cannot inspect get longer.
const SOURCE_LOAD_TIMEOUT_MS = 15000;
const EMBED_GRACE_MS = 25000;

function hostOf(url: string): string {
  const m = String(url ?? '').match(/^https?:\/\/([^/?#]+)/i);
  return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
}

/** The same host or a subdomain of it: a player may move between its own mirrors, and nothing else. */
function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
}

export type EmbedPlayerProps = {
  /** The page to load. */
  page: string;
  /** The name shown in the header, usually the title being played. */
  title?: string;
  /** True when another source is available, which shows the "Next source" control. */
  hasNext: boolean;
  /** Advances to the next source. Returns false when there is none left. */
  onNextSource: () => boolean;
  /** Stops playback and hides this panel. */
  onClose: () => void;
  palette: { bg: string; text: string; muted: string; danger: string };
};

export function EmbedPlayer({ page, title, hasNext, onNextSource, onClose, palette }: EmbedPlayerProps) {
  const [state, setState] = useState<'loading' | 'playing' | 'stalled' | 'verify'>('loading');
  const frameRef = useRef<ElementRef<typeof WebView>>(null);
  const probeSeq = useRef(0);
  const waiters = useRef(new Map<string, (probe: PlayerProbe | null) => void>());

  // Ask the page whether a <video> is actually running. Resolves null if it does not answer in time.
  function probePlayer(): Promise<PlayerProbe | null> {
    const ref = frameRef.current;
    if (!ref) return Promise.resolve(null);
    const id = 'p' + ++probeSeq.current;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        waiters.current.delete(id);
        resolve(null);
      }, 2500);
      waiters.current.set(id, (probe) => {
        clearTimeout(timer);
        resolve(probe);
      });
      ref.injectJavaScript(
        `(function(){var id=${JSON.stringify(id)};` +
          `var send=function(o){try{window.ReactNativeWebView.postMessage(JSON.stringify(o));}catch(e){}};` +
          `try{send({__probe:id,data:(${PLAYER_PROBE_JS})()});}catch(e){send({__probe:id,data:null});}})();true;`,
      );
    });
  }

  function onMessage(event: WebViewMessageEvent) {
    let msg: { __probe?: string; data?: PlayerProbe | null } | null = null;
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    const id = msg?.__probe;
    if (!id) return;
    const settle = waiters.current.get(id);
    if (!settle) return;
    waiters.current.delete(id);
    settle(msg?.data ?? null);
  }

  // Android back closes the panel instead of leaving the screen.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose]);

  // The watchdog: poll the page and decide, four times, what is happening.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let startedAt = Date.now();
    let sawFrame = false;
    let settled = false;
    let verifying = false;

    const check = async () => {
      if (cancelled || settled) return;
      const probe = await probePlayer();
      if (cancelled || settled) return;
      if (probe) {
        // A captcha is not a stalled source: pause the budget, prompt the person, and keep watching for
        // the token so playback continues by itself once the check is ticked.
        if (probe.needsVerify) {
          if (!verifying) {
            verifying = true;
            setState('verify');
          }
          startedAt = Date.now();
          timer = setTimeout(() => void check(), 900);
          return;
        }
        if (verifying) {
          verifying = false;
          startedAt = Date.now();
          setState('loading');
        }
        // A running <video> is proof the source works; data buffered (readyState >= 2) is enough even when
        // autoplay was blocked.
        if (probe.playing || (probe.video && probe.ready >= 2)) {
          settled = true;
          setState('playing');
          return;
        }
        if (probe.frames > 0) sawFrame = true;
        if (/not available|no sources|unavailable|try another|failed to load|404/.test(probe.text)) {
          settled = true;
          if (!onNextSource()) setState('stalled');
          return;
        }
      }
      // Give up on a page that has produced nothing: less patience when there is no frame to wait for.
      const budget = sawFrame ? EMBED_GRACE_MS : SOURCE_LOAD_TIMEOUT_MS;
      if (Date.now() - startedAt > budget) {
        settled = true;
        if (!onNextSource()) setState('stalled');
        return;
      }
      timer = setTimeout(() => void check(), 900);
    };

    void check();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // One page, one watchdog. The parent keys this component by page and source index, so a new source is
    // a new mount with a fresh budget rather than this one inheriting the time the last one spent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  return (
    <View style={styles.overlay}>
      <View style={[styles.header, { backgroundColor: palette.bg }]}>
        <Text numberOfLines={1} style={{ flex: 1, color: palette.text, fontWeight: '600' }}>
          {title || 'Video'}
        </Text>
        {state === 'loading' ? (
          <Text style={{ color: palette.muted, fontSize: 12 }}>Loading…</Text>
        ) : state === 'verify' ? (
          <Text style={{ color: palette.text, fontSize: 12, fontWeight: '700' }}>Tick the check ✓</Text>
        ) : state === 'stalled' ? (
          <Text style={{ color: palette.muted, fontSize: 12 }}>No source started</Text>
        ) : null}
        {hasNext ? (
          <Pressable onPress={() => onNextSource()} hitSlop={10}>
            <Text style={{ color: palette.text, fontWeight: '600', fontSize: 13 }}>Next source</Text>
          </Pressable>
        ) : null}
        <Pressable onPress={onClose} hitSlop={10}>
          <Text style={{ color: palette.text, fontWeight: '700', fontSize: 16 }}>Close</Text>
        </Pressable>
      </View>
      <WebView
        ref={frameRef}
        source={{ uri: page }}
        style={styles.frame}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        allowsFullscreenVideo
        mediaPlaybackRequiresUserAction={false}
        setSupportMultipleWindows={false}
        onMessage={onMessage}
        // Ad pop-ups on these players redirect to other sites, and the https ones iOS resolves as universal
        // links are what launch another app. App schemes are refused in every frame; top-frame navigation
        // must stay on the page's own host. Player iframes are untouched.
        onShouldStartLoadWithRequest={(req) => {
          if (req.url !== 'about:blank' && !/^https?:/i.test(req.url)) return false;
          if (!req.isTopFrame) return true;
          return sameSite(hostOf(req.url), hostOf(page));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 10 },
  frame: { flex: 1, backgroundColor: '#000' },
});
