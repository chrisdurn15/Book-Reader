"""Ask every site for one episode by TMDB id — no search, no site list to maintain.

Each site is tried through a vocabulary of show/episode URL shapes. When a stream appears for the
episode, the same shape is fetched for episode 1: identical streams mean the site ignored the episode
(the commonest false positive). Results append to scan_results.jsonl.

    python dump_scripts.mjs                     # once, from the repo root
    python scan_by_id.py --show-id 326 --season 1 --episode 6 --from-fmhy

Confirm anything it calls a candidate before trusting it — see FRONTSIDE-MINING.md: compare resource
ids or HLS segment lists between episodes, and read the duration (an episode is ~29 min, an ad is
seconds). Sites that serve ads instead of content show up as one URL shared by several sites.
"""
import argparse, asyncio, json, os, re, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
MEDIA = re.compile(r"\.(m3u8|mp4|mpd|m4v|webm)(\?|#|$)", re.I)
JUNK = re.compile(r"trailer|imdb-video|media-amazon|youtube|youtu\.be|vimeo|adsystem|doubleclick|/ads?/", re.I)
CHALLENGE = re.compile(r"just a moment|performing security verification|checking your browser|attention required", re.I)

ARGS = None
S = None
OUT = None
SHOW_SHAPES = {"show /tv/{id}", "show /series/{id}", "show /show/{id}", "show /title/tv/{id}"}
# Show pages first: a site that lists episodes tells us its own episode shape, which is the only
# reliable way to pick the right one. Direct episode URLs follow, for sites whose show page is a shell.
SHAPES = [
    ("show /tv/{id}", "https://{d}/tv/{id}"),
    ("episode /play?id=", "https://{d}/play?id={id}&type=tv&season={s}&episode={e}"),
    ("episode /watch/tv/", "https://{d}/watch/tv/{id}?season={s}&episode={e}"),
    ("show /series/{id}", "https://{d}/series/{id}"),
    ("show /show/{id}", "https://{d}/show/{id}"),
    ("show /title/tv/{id}", "https://{d}/title/tv/{id}"),
    ("episode /tv/?play=1", "https://{d}/tv/{id}?play=1&season={s}&episode={e}"),
]


def host_of(url):
    m = re.match(r"^https?://([^/?#]+)", url or "")
    return (m.group(1).lower().replace("www.", "") if m else "")


def same(a, b):
    a, b = (a or "").lower().replace("www.", ""), (b or "").lower().replace("www.", "")
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


class Page:
    def __init__(self, page):
        self.page = page
        self.requests = []
        self.host = ""
        page.on("request", lambda r: self.requests.append(r.url))

    async def gate(self, route, request):
        try:
            if request.is_navigation_request() and request.frame == self.page.main_frame:
                h = host_of(request.url)
                if h and not same(h, self.host):
                    return await route.abort()
            return await route.continue_()
        except Exception:
            return await route.continue_()

    async def go(self, url, wait=4000):
        self.host = host_of(url)
        self.requests.clear()
        try:
            await self.page.goto(url, wait_until="domcontentloaded", timeout=25000)
        except Exception:
            return False
        await self.page.wait_for_timeout(wait)
        return True

    async def detail(self):
        try:
            return await asyncio.wait_for(self.page.evaluate("(" + S["detail"] + ")()"), timeout=8000) or {}
        except Exception:
            return {}

    async def text(self):
        try:
            return " ".join((await self.page.evaluate("() => document.body.innerText"))[:300].split())
        except Exception:
            return ""

    def real(self):
        return [u for u in self.requests if MEDIA.search(u) and not JUNK.search(u)]


async def capture(pg, url):
    """Load a page, then look for a stream: on the page, in its embed, after a click, after a retry."""
    if not await pg.go(url):
        return None
    if CHALLENGE.search(await pg.text()):
        await pg.page.wait_for_timeout(10000)
        if CHALLENGE.search(await pg.text()):
            return "challenge"
    found = pg.real()
    if found:
        return {"stream": found[0], "where": "page", "player": host_of(url), "referer": host_of(pg.page.url)}
    d = await pg.detail()
    frames = [u for u in (d.get("urls") or []) if not JUNK.search(u) and not MEDIA.search(u) and u != url]
    for frame in frames[:2]:
        if not await pg.go(frame, 12000):
            continue
        found = pg.real()
        if found:
            return {"stream": found[0], "where": "embed", "player": host_of(frame), "referer": host_of(frame), "embed": frame}
    if frames:
        await pg.go(url, 3000)
    for script, label, wait in ((S["click"], "click", 8000), (S["retry"], "retry", 8000)):
        try:
            await pg.page.evaluate("(" + script + ")()")
        except Exception:
            pass
        await pg.page.wait_for_timeout(wait)
        found = pg.real()
        if found:
            return {"stream": found[0], "where": label, "player": host_of(pg.page.url), "referer": host_of(pg.page.url)}
    return None


async def scan(browser, domain):
    rec = {"domain": domain, "at": int(time.time())}
    ctx = await browser.new_context(user_agent=UA, viewport={"width": 1280, "height": 800})
    page = await ctx.new_page()
    pg = Page(page)
    await ctx.route("**/*", pg.gate)
    try:
        for label, shape in SHAPES:
            url = shape.format(d=domain, id=ARGS.show_id, s=ARGS.season, e=ARGS.episode)
            if not await pg.go(url, 4000):
                continue
            if CHALLENGE.search(await pg.text()):
                rec["challenge_at"] = url
                continue
            target, baseline = url, None
            if label in SHOW_SHAPES:
                d = await pg.detail()
                eps = [e["url"] for e in (d.get("episodes") or [])]
                if eps:
                    e6 = [u for u in eps
                          if re.search(r"[?&](?:episode|ep|e)=%d(\D|$)" % ARGS.episode, u)
                          and re.search(r"[?&](?:season|series|s)=%d(\D|$)" % ARGS.season, u)]
                    e1 = [u for u in eps if re.search(r"[?&](?:episode|ep|e)=1(\D|$)", u)]
                    if not e6:
                        continue
                    target, baseline = e6[0], (e1[0] if e1 else None)
                else:
                    heading = d.get("title") or d.get("docTitle") or ""
                    if not re.search(re.escape(ARGS.query.split()[0]), heading, re.I):
                        continue
                    q = "season=%d&episode=%d" % (ARGS.season, ARGS.episode)
                    target = url + ("&" if "?" in url else "?") + q
                    baseline = url + ("&" if "?" in url else "?") + "season=%d&episode=1" % ARGS.season
            got = await capture(pg, target)
            if got == "challenge":
                rec["challenge_at"] = target
                continue
            if not got:
                continue
            same_as_e1 = False
            if baseline:
                other = await capture(pg, baseline)
                if isinstance(other, dict) and other.get("stream") == got.get("stream"):
                    same_as_e1 = True
            rec.update(shape=label, episode_url=target, stream=got["stream"][:170],
                       same_as_e1=same_as_e1, result="CANDIDATE" if not same_as_e1 else "ignores episode")
            return rec
        rec["result"] = "challenge" if rec.get("challenge_at") else "no stream for this id"
        return rec
    except Exception as e:
        rec["result"] = "error: " + str(e)[:110]
        return rec
    finally:
        await ctx.close()


async def main():
    global ARGS, S, OUT
    ap = argparse.ArgumentParser()
    ap.add_argument("--query", default="red dwarf")
    ap.add_argument("--show-id", default="326")
    ap.add_argument("--season", type=int, default=1)
    ap.add_argument("--episode", type=int, default=6)
    ap.add_argument("--sites", nargs="*", default=[])
    ap.add_argument("--from-fmhy", action="store_true")
    ap.add_argument("--concurrency", type=int, default=5)
    ap.add_argument("--per-site-seconds", type=int, default=150)
    ARGS = ap.parse_args()

    S = json.load(open(os.path.join(HERE, "scripts.json"), encoding="utf-8"))
    OUT = os.path.join(HERE, "scan_results.jsonl")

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
                rec = await asyncio.wait_for(scan(browser, domain), ARGS.per_site_seconds)
            except asyncio.TimeoutError:
                rec = {"domain": domain, "result": "timeout"}
            except Exception as e:
                rec = {"domain": domain, "result": "error: " + str(e)[:110]}
            with open(OUT, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec) + "\n")
            done += 1
            print(f"[{done}/{len(domains)}] {domain}: {rec.get('result')}"
                  + (" via " + rec["shape"] if rec.get("shape") else ""), flush=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        await asyncio.gather(*[one(browser, d) for d in domains])
        await browser.close()


asyncio.run(main())
