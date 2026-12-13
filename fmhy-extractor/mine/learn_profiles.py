"""Learn how each site is searched, and fingerprint it so a renamed mirror inherits the recipe.

The app does this at runtime and remembers it per domain; this exists to do it in bulk after the site
list changes, and to see the shapes side by side. For every host it records the framework fingerprint,
whether there is a search box, which search route returns matching cards, whether cards carry posters,
and the episode URL shape on the item page.

    python dump_scripts.mjs                    # once, from the repo root
    python list_sites.py --sections multi-server
    python learn_profiles.py --from-fmhy
"""
import argparse, asyncio, json, os, re, sys, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
ARGS = None
S = None
DETAIL = None
OUT = os.path.join(HERE, "profiles.jsonl")
FIRST = "red"

# The URL routes the app tries, in its order. Learned families are recorded as templates, not as the
# query they happened to carry.
SEARCH_PATHS = ["/search/movie/{q}", "/search?q={q}", "/search/?q={q}", "/?q={q}&search=1", "/browse/{q}", "/search/{q}"]

FINGERPRINT_JS = """() => {
  const has = (sel) => { try { return !!document.querySelector(sel); } catch (e) { return false; } };
  const scripts = Array.from(document.querySelectorAll('script'));
  const inline = (needle) => scripts.some((s) => (s.textContent || '').indexOf(needle) >= 0);
  const generator = (document.querySelector('meta[name="generator"]') || {}).content || '';
  const framework = has('script#__NEXT_DATA__') || inline('self.__next_f') ? 'next'
    : has('script#__NUXT_DATA__') ? 'nuxt'
    : /vitepress/i.test(generator) ? 'vitepress'
    : scripts.some((s) => /\\/assets\\/.*\\.js/i.test(s.getAttribute('src') || '')) ? 'vite'
    : 'plain';
  return {
    framework,
    box: has('input[type="search"], input[name="q"], input[name="s"], input[placeholder*="earch"]'),
    anchors: document.querySelectorAll('a[href]').length,
    cards: document.querySelectorAll('[data-media-card="true"]').length,
  };
}"""


def host_of(u):
    m = re.match(r"^https?://([^/?#]+)", u or "")
    return (m.group(1).lower().replace("www.", "") if m else "")


def same(a, b):
    a, b = (a or "").lower().replace("www.", ""), (b or "").lower().replace("www.", "")
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


def family(url):
    u = url.lower()
    if "/search/movie/" in u:
        return "search-movie"
    if "/search/?q=" in u:
        return "search-q-slash"
    if "/search?q=" in u:
        return "search-q"
    if "/browse/" in u:
        return "browse"
    if "/?q=" in u:
        return "home-q"
    if re.search(r"/search/[^?]", u):
        return "search-path"
    return "other"


async def probe(browser, domain):
    rec = {"domain": domain, "at": int(time.time())}
    ctx = await browser.new_context(user_agent=UA, viewport={"width": 1400, "height": 900})
    page = await ctx.new_page()
    state = {"host": domain}

    async def gate(route, request):
        try:
            if request.is_navigation_request() and request.frame == page.main_frame:
                h = host_of(request.url)
                if h and not same(h, state["host"]):
                    return await route.abort()
            return await route.continue_()
        except Exception:
            return await route.continue_()

    await ctx.route("**/*", gate)

    async def go(url, wait=3000):
        state["host"] = host_of(url)
        try:
            await page.goto(url, wait_until="domcontentloaded", timeout=28000)
        except Exception as e:
            rec.setdefault("nav_errors", []).append(str(e)[:50])
            return False
        await page.wait_for_timeout(wait)
        return True

    async def cards():
        try:
            got = await asyncio.wait_for(page.evaluate("(" + S["cards"] + ")()"), timeout=9000) or []
        except Exception:
            return []
        return [c for c in got if FIRST in (c.get("title") or "").lower()]

    try:
        if not await go("https://" + domain + "/", 5000):
            rec["result"] = "dead"
            return rec
        fp = await page.evaluate(FINGERPRINT_JS)
        rec["fingerprint"] = fp
        rec["fingerprint_key"] = f"{fp['framework']}+{'box' if fp['box'] else 'nobox'}"
        rec["landed"] = page.url[:80]

        hits = []
        typed = False
        try:
            typed = bool(await page.evaluate("(" + S["type"] + ")()"))
        except Exception:
            pass
        rec["typed"] = typed
        if typed:
            for _ in range(5):
                hits = await cards()
                if hits:
                    break
                await page.wait_for_timeout(1200)
        if hits:
            rec["search"] = {"strategy": "typed"}
        else:
            for path in SEARCH_PATHS:
                url = "https://" + domain + path.replace("{q}", "red%20dwarf")
                if not await go(url, 4000):
                    continue
                for _ in range(3):
                    hits = await cards()
                    if hits:
                        break
                    await page.wait_for_timeout(900)
                if hits:
                    rec["search"] = {"strategy": "url", "family": family(url)}
                    break

        rec["cards"] = [{"t": (c.get("title") or "")[:40], "kind": c.get("kind"), "poster": bool(c.get("thumb"))}
                        for c in hits[:3]]
        if hits:
            ident = hits[0].get("id") or ""
            url = ident if ident.startswith("http") else "https://" + domain + "/" + ident.lstrip("/")
            rec["item_url"] = url[:110]
            if await go(url, 6000):
                try:
                    d = await asyncio.wait_for(page.evaluate("(" + DETAIL + ")()"), timeout=9000) or {}
                except Exception:
                    d = {}
                eps = [e.get("url", "") for e in (d.get("episodes") or [])]
                shapes = set()
                for e in eps:
                    if re.search(r"[?&]episode=", e):
                        shapes.add("query ?season=&episode=")
                    elif re.search(r"/season/\d+/episode/", e):
                        shapes.add("/season/<s>/episode/<e>")
                    elif re.search(r"season-\d+-episode-\d+", e):
                        shapes.add("season-<s>-episode-<e>")
                    elif re.search(r"/\d+/\d+$", e):
                        shapes.add("/<s>/<e>")
                rec["episodes"] = len(eps)
                rec["episode_shapes"] = sorted(shapes)
                rec["player_hosts"] = sorted({host_of(u) for u in (d.get("urls") or []) if host_of(u) and not same(host_of(u), domain)})[:4]
        rec["result"] = "learned" if hits else "not searchable"
    except Exception as e:
        rec["result"] = "error: " + str(e)[:90]
    finally:
        await ctx.close()
    return rec


async def main():
    global ARGS, S, DETAIL
    ap = argparse.ArgumentParser()
    ap.add_argument("--sites", nargs="*", default=[])
    ap.add_argument("--from-fmhy", action="store_true")
    ap.add_argument("--concurrency", type=int, default=5)
    ARGS = ap.parse_args()
    S = json.load(open(os.path.join(HERE, "scripts.json"), encoding="utf-8"))
    DETAIL = S["detail"]
    domains = list(ARGS.sites)
    if ARGS.from_fmhy:
        with open(os.path.join(HERE, "fmhy_hosts.txt"), encoding="utf-8") as f:
            domains += f.read().split()
    domains = list(dict.fromkeys(domains))
    if not domains:
        raise SystemExit("no sites: pass --sites or --from-fmhy (see list_sites.py)")

    sem = asyncio.Semaphore(ARGS.concurrency)
    done = 0

    async def one(browser, domain):
        nonlocal done
        async with sem:
            try:
                rec = await asyncio.wait_for(probe(browser, domain), 110)
            except asyncio.TimeoutError:
                rec = {"domain": domain, "result": "timeout"}
            except Exception as e:
                rec = {"domain": domain, "result": "error: " + str(e)[:80]}
            with open(OUT, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec) + "\n")
            done += 1
            print(f"[{done}/{len(domains)}] {domain}: {rec.get('result')}"
                  f" | {rec.get('fingerprint_key')} typed={rec.get('typed')}"
                  f" | {(rec.get('search') or {}).get('strategy')} eps={rec.get('episodes')}", flush=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        await asyncio.gather(*[one(browser, d) for d in domains])
        await browser.close()


asyncio.run(main())
