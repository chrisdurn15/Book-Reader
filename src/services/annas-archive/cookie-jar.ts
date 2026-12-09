/**
 * CookieJar — per-domain cookie storage for Cloudflare challenges.
 *
 * Cloudflare binds cf_clearance / _cfuvid cookies to the specific mirror domain
 * that issued them, and only for a short window. So we capture the cookies from
 * the challenge page (via the hidden WebView) and store them keyed by domain,
 * then replay them on the real search/detail/download requests.
 */

export interface RawCookieEntry {
  domain: string;
  cookies: string; // raw "name=value; name=value"
}

export class CookieJar {
  private store = new Map<string, Map<string, string>>();

  constructor(initial?: RawCookieEntry[]) {
    for (const entry of initial ?? []) this.mergeRaw(entry.domain, entry.cookies);
  }

  /** Parse a raw "a=b; c=d" string and add the entries under `domain`. */
  mergeRaw(domain: string, raw: string): void {
    for (const pair of raw.split(';')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!name) continue;
      const scope = this.scope(domain, name);
      if (scope) this.store.get(scope)?.set(name, value);
    }
  }

  /** Capture cookies from a document.cookie string on `domain`. */
  captureFromDocument(domain: string, documentCookie: string): void {
    this.mergeRaw(domain, documentCookie);
  }

  /** Return cookies as a "name=value; name=value" header value for `domain`. */
  toHeader(domain: string): string | null {
    const scopeMap = this.scopeMap(domain);
    if (!scopeMap || scopeMap.size === 0) return null;
    return Array.from(scopeMap.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  has(domain: string, name?: string): boolean {
    const scopeMap = this.scopeMap(domain);
    if (!scopeMap) return false;
    return name ? scopeMap.has(name) : scopeMap.size > 0;
  }

  clear(domain: string): void {
    const scopeKey = this.scope(domain);
    if (scopeKey) this.store.delete(scopeKey);
  }

  private scope(domain: string, name?: string): string {
    const lower = domain.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    for (const s of [lower, `.${lower}`, '.']) {
      const scopeMap = this.store.get(s);
      if (scopeMap) {
        if (name) return scopeMap.has(name) ? s : '';
        return s;
      }
    }
    return '';
  }

  private scopeMap(domain: string): Map<string, string> | undefined {
    const scopeKey = this.scope(domain);
    return scopeKey ? this.store.get(scopeKey) : undefined;
  }
}
