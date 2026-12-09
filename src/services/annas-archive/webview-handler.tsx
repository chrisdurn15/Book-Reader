/**
 * WebViewHandler — React Native hidden WebView for handling Cloudflare challenges.
 *
 * Usage pattern (see README):
 *   1. Load the URL in a hidden, full-screen WebView.
 *   2. Wait for the challenge to resolve (onChallengeAccepted).
 *   3. Then read document.cookie via the injected script to capture cf_clearance / _cfuvid,
 *      and use those cookies on subsequent fetch requests.
 */

import { Platform, StyleSheet, View } from 'react-native';
import type { WebViewProps } from 'react-native-webview';
import { WebView } from 'react-native-webview';

export interface WebViewHandlerProps extends Omit<WebViewProps, 'onLoad' | 'onError'> {
  onLoad?: () => void;
  onError?: (error: Error) => void;
  onChallengeAccepted?: () => void;
}

/** Injected JS: wait for the challenge, then capture cookies into a window var. */
export const CAPTURE_COOKIES_JS = `(function () {
  var ready = function () {
    return /cf_clearance=|_cfuvid=/.test(document.cookie) ||
           document.querySelectorAll('a[href^="/md5/"]').length > 0;
  };
  (function poll() {
    if (ready()) {
      window.__capturedCookies = document.cookie;
      window.ReactNativeWebView.postMessage(
        JSON.stringify({ type: 'cookies-captured', cookies: document.cookie }),
      );
      return;
    }
    setTimeout(poll, 500);
  })();
})();`;

/** Injected JS: return the raw document.cookie as a PostMessage payload. */
export const GET_COOKIES_JS = `window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'cookies', cookies: document.cookie }));`;

/** Injected JS: return the rendered md5 links as JSON. */
export const GET_RESULTS_JS = `window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'results', results: Array.from(document.querySelectorAll('a[href^="/md5/"]')).map(function(a){ var href = a.getAttribute('href')||''; var txt = (a.textContent||'').trim(); return { md5: (href.match(/\\/md5\\/(\\w+)/)||[,''])[1].toLowerCase(), title: txt.slice(0,200) } }) }));`;

/**
 * A hidden, full-screen WebView that silently handles Cloudflare challenges.
 * After the challenge resolves, the injected JS captures cookies via PostMessage.
 */
export function HiddenWebView({ onLoad, onError, onChallengeAccepted, ...rest }: WebViewHandlerProps) {
  return (
    <View style={styles.container}>
      <WebView
        {...rest}
        originWhiteList={['*']}
        onMessage={(event) => {
          try {
            const payload = typeof event.nativeEvent.data === 'string' ? JSON.parse(event.nativeEvent.data) : null;
            if (payload && payload.type === 'cookies-captured') {
              onChallengeAccepted?.();
            }
          } catch {
            /* ignore non-JSON messages */
          }
        }}
        onError={(syntheticEvent) => {
          const { nativeEvent } = syntheticEvent;
          if (!nativeEvent) return;
          onError?.(new Error(nativeEvent.description || 'WebView error'));
        }}
        style={styles.webView}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  webView: {
    flex: 1,
    backgroundColor: 'transparent',
  },
});

export default HiddenWebView;
