/**
 * DetailRenderer — renders the Anna's Archive detail page inside a hidden WebView
 * to (a) capture the real download button href once file delivery is finalized, and
 * (b) surface the account-gated state while it's still in progress.
 *
 * The static HTML for the detail page only contains "Log in to access downloads"
 * buttons (direct delivery is "being finalized" upstream). The SPA hydrates the
 * download buttons from the account/membership flow at runtime, and the actual file
 * URL may only appear after login. A WebView (unlike bare fetch, which is CORS-blocked
 * for the account flow) can render the page, solve the Cloudflare challenge, and read
 * the fully-rendered DOM.
 */

import { WebView } from 'react-native-webview';
import type { WebViewProps } from 'react-native-webview';
import type { CookieJar } from './cookie-jar';

export interface DetailRendererProps extends Omit<WebViewProps, 'onLoad' | 'onError'> {
  onReady?: (payload: DetailRenderMessage) => void;
  onError?: (error: Error) => void;
}

export interface DetailRenderResult {
  /** Absolute download URL found in the rendered DOM (may be empty while gated). */
  downloadUrl: string;
  /** Present when direct delivery is not yet available (account/login required). */
  gated: boolean;
  /** The "Log in to access downloads" button href, if any. */
  loginUrl: string | null;
  /** Mirrors the rendered page to (same-origin cookies). */
  mirrorUrl: string;
  /** Title of the rendered page. */
  title: string;
}

export interface DetailRenderOptions {
  bookId: string;
  baseUrl: string;
  cookieJar?: CookieJar;
  mirrorUrl?: string;
}

/**
 * Injected JS: wait for the SPA to finish hydrating (download buttons or login button
 * present), then report the download URL(s), login URL, and page title as JSON.
 *
 * Anna's Archive download buttons look like:
 *   <a class="custom-a archive-download-primary" href="https://.../account">Log in to access downloads</a>
 *   <a class="text-xs archive-download-inline" href="https://.../account">Log in to access downloads</a>
 *
 * When file delivery is finalized, the href points at the real file/mirror route.
 */
export const RENDER_DETAIL_JS = `(function () {
  var ready = function () {
    return (
      /Log in to access downloads/.test(document.body.textContent) ||
      document.querySelectorAll('a[href*="/account"]').length > 0
    );
  };

  var result = { downloadUrl: '', gated: true, loginUrl: null, title: '' };

  (function poll() {
    if (ready()) {
      var downloadLinks = Array.from(document.querySelectorAll('a'));
      var realUrl = null;
      for (var i = 0; i < downloadLinks.length; i++) {
        var href = downloadLinks[i].getAttribute('href') || '';
        if (/\\.(epub|pdf|fb2|mobi)$/i.test(href) || /\\/dl\\//i.test(href) || /\\/download\\//i.test(href)) {
          realUrl = href;
          break;
        }
      }
      if (realUrl) {
        result.downloadUrl = realUrl;
        result.gated = false;
      } else {
        var loginBtn = null;
        for (var j = 0; j < downloadLinks.length; j++) {
          if (/Log in to access downloads/i.test(downloadLinks[j].textContent || '')) {
            loginBtn = downloadLinks[j];
            break;
          }
        }
        result.gated = true;
        result.loginUrl = loginBtn ? loginBtn.getAttribute('href') || null : null;
      }
      result.title = document.title;
      window.ReactNativeWebView.postMessage(
        JSON.stringify({ type: 'detail-ready', payload: result }),
      );
      return;
    }
    setTimeout(poll, 500);
  })();
})();`;

export interface DetailRenderMessage {
  type: 'detail-ready';
  payload: {
    downloadUrl: string;
    gated: boolean;
    loginUrl: string | null;
    title: string;
  };
}

/**
 * A hidden, full-screen WebView that renders the Anna's Archive detail page.
 * It solves the Cloudflare challenge, then posts the rendered DOM info back via
 * PostMessage when the download/login buttons appear.
 */
export function DetailRendererComponent({ onReady, onError, ...rest }: DetailRendererProps) {
  return (
    <WebView
      {...rest}
      originWhiteList={['*']}
      onMessage={(event) => {
        try {
          const payload = typeof event.nativeEvent.data === 'string' ? JSON.parse(event.nativeEvent.data) : null;
          if (payload && payload.type === 'detail-ready') {
            onReady?.(payload);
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
  );
}

const styles = {
  webView: {
    flex: 1,
    backgroundColor: 'transparent',
  },
};
