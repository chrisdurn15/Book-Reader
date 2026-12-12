"""Ask every curated frontside for one episode, and record what each one does.

The app's own page scripts are used (dump_scripts.mjs), so a site that "fails" here fails in the app
too. One JSON object per site is appended to results.jsonl, so a partial run is still useful.

    python dump_scripts.mjs ...            # once, from the repo root
    python mine_sites.py --query "red dwarf" --show-id 326 --season 1 --episode 6 \
        --sites a.example b.example ...    # or --from-fmhy to use list_sites.py's output

Result values: "PLAYED in page", "PLAYED in embed", "PLAYED after click", "silent",
"detail is not the show", "no search results", "timeout".
"""
import argparse, asyncio, json, os, re, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
MEDIA = re.compile(r"\.(m3u8|mp4|mpd|m4v|webm)(\?|#|$)", re.I)
# Never the episode: trailers, ads, tracking pixels.
JUNK = re.compile(r"trailer|imdb-video|media-amazon|youtube|youtu\.be|vimeo|adsystem|doubleclick|/ads?/", re.I)

ARGS = None
S = None
OUT = None


def host_of(url):
    m = re.match(r"^https?://([^/?#]+)", url or "")
    return (m.group(1).lower().replace("www.", "") if m else "")


def same(a, b):
    a, b = (a or "").lower().replace("www.", ""), (b or "").lower().replace("www.", "")
    return bool(a and b) and (a == b or a.endswith("." + b) or b.endswith("." + a))


def detail_url(domain, ident):
    if re.match(r"^https?://", ident):
        return ident
    if ident.startswith("/"):
        return "https://" + domain + ident
    return "https://" + domain + "/" + ident


def with_numbers(url, season, episode):
    out = re.sub(r"([?&](?:season|series|s)=)\d+", r"\g<1>" + str(season), url, flags=re.I)
    return re.sub(r"([?&](?:episode|ep|e)=)\d+", r"\g<1>" + str(episode), out, flags=re.I)


async def evaluate(page, expr, timeout=8000):
    return await asyncio.wait_for(page.evaluate("(" + expr + ")()"), timeout=timeout)


async def read_cards(page):
    try:
        cards = await evaluate(page, S["cards"], 8000) or []
    except Exception:
        return []
    first = ARGS.query.split()[0]
    return [c for c in cards if first in (c.get("title") or "").lower()]


async def mine(browser, domain):
    rec = {"domain": domain, "at": int(time.time()), "query": ARGS.query}
    ctx = await browser.new_context(user_agent=UA, viewport={"width": 1280, "height": 800})
    page = await ctx.new_page()
    state = {"host": domain}
    requests = []
    page.on("request", lambda r: requests.append(r.url))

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

    async def go(url, wait=2500):
        state["host"] = host_of(url)
        try:
            await page.goto(url, wait_until="domcontentloaded", timeout=30000)
        except Exception as e:
            rec.setdefault("nav_errors", []).append(host_of(url) + ": " + str(e)[:60])
            return False
        await page.wait_for_timeout(wait)
        return True

    def real_media():
        return [u for u in requests if MEDIA.search(u) and not JUNK.search(u)]

    try:
        # 1) The site's own search box, which is what the app uses first.
        cards = []
        if await go("https://" + domain + "/", 3000):
            rec["landed"] = page.url[:90]
            try:
                typed = await evaluate(page, S["type"], 5000)
            except Exception:
                typed = False
            if not typed:
                try:
                    await evaluate(page, S["open"], 3000)
                except Exception:
                    pass
                await page.wait_for_timeout(900)
                try:
                    typed = await evaluate(page, S["type"], 5000)
                except Exception:
                    typed = False
            if typed:
                for _ in range(6):
                    cards = await read_cards(page)
                    if cards:
                        break
                    await page.wait_for_timeout(1200)
                rec["search"] = "typed box"
        # 2) URL patterns when the box was no use.
        if not cards:
            for path in S["searchPaths"]:
                if not await go("https://" + domain + path, 2500):
                    continue
                for _ in range(4):
                    cards = await read_cards(page)
                    if cards:
                        break
                    await page.wait_for_timeout(1000)
                if cards:
                    rec["search"] = "url " + path
                    break
        if not cards:
            rec["result"] = "no search results"
            return rec

        rec["card"] = {"id": cards[0]["id"], "title": cards[0]["title"][:60]}
        # 3) The detail page.
        durl = detail_url(domain, cards[0]["id"])
        rec["detail_url"] = durl[:110]
        if not await go(durl, 5000):
            rec["result"] = "detail did not load"
            return rec
        try:
            detail = await evaluate(page, S["detail"], 8000) or {}
        except Exception:
            detail = {}
        eps = [e["url"] for e in (detail.get("episodes") or [])]
        players = [u for u in (detail.get("urls") or []) if not JUNK.search(u)]
        rec["detail"] = {"heading": (detail.get("title") or detail.get("docTitle") or "")[:60],
                         "episodes": len(eps), "episode_urls": eps[:3], "players": players[:3]}
        heading = (detail.get("title") or detail.get("docTitle") or "")
        # A search result that opens an unrelated page means the card was not this show at all.
        if not eps and ARGS.query.split()[0].lower() not in heading.lower():
            rec["result"] = "detail is not the show"
            return rec

        # 4) The episode page, in the site's own shape where the page showed one.
        targets = []
        for u in eps:
            if re.search(r"[?&](?:episode|ep|e)=%d(\D|$)" % ARGS.episode, u) and \
               re.search(r"[?&](?:season|series|s)=%d(\D|$)" % ARGS.season, u):
                targets.append(u)
        if eps:
            targets.append(with_numbers(eps[0], ARGS.season, ARGS.episode))
        q = "season=%d&episode=%d" % (ARGS.season, ARGS.episode)
        targets.append(durl + ("&" if "?" in durl else "?") + q)
        same_host_players = [u for u in players if same(host_of(u), domain)]
        if same_host_players:
            targets.append(same_host_players[0] + ("&" if "?" in same_host_players[0] else "?") + q)
        targets = list(dict.fromkeys(targets))[:3]
        rec["targets"] = [t[:110] for t in targets]

        for target in targets:
            requests.clear()
            if not await go(target, 4000):
                continue
            try:
                ep_detail = await evaluate(page, S["detail"], 8000) or {}
            except Exception:
                ep_detail = {}
            frames = [u for u in (ep_detail.get("urls") or [])
                      if not JUNK.search(u) and not MEDIA.search(u) and u != target]
            rec["episode_page"] = {"heading": (ep_detail.get("title") or ep_detail.get("docTitle") or "")[:60],
                                   "players": frames[:3]}
            found = real_media()
            if found:
                rec.update(result="PLAYED in page", stream=found[0][:160],
                           player_host=host_of(found[0]), referer=host_of(page.url))
                return rec
            for frame in frames[:2]:
                requests.clear()
                if not await go(frame, 12000):
                    continue
                found = real_media()
                if found:
                    rec.update(result="PLAYED in embed", stream=found[0][:160],
                               player_host=host_of(page.url), embed_url=frame[:130],
                               referer=host_of(frame))
                    return rec
            if not frames:
                for label, script, wait in (("click", S["click"], 9000), ("retry", S["retry"], 9000)):
                    try:
                        await evaluate(page, script, 3000)
                    except Exception:
                        pass
                    await page.wait_for_timeout(wait)
                    found = real_media()
                    if found:
                        rec.update(result="PLAYED after " + label, stream=found[0][:160],
                                   player_host=host_of(page.url), referer=host_of(page.url))
                        return rec
        rec["result"] = "silent"
        return rec
    except asyncio.TimeoutError:
        rec["result"] = "timeout"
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
    ap.add_argument("--from-fmhy", action="store_true", help="use the hosts written by list_sites.py")
    ap.add_argument("--concurrency", type=int, default=6)
    ap.add_argument("--per-site-seconds", type=int, default=75)
    ARGS = ap.parse_args()

    S = json.load(open(os.path.join(HERE, "scripts.json"), encoding="utf-8"))
    OUT = os.path.join(HERE, "results.jsonl")

    domains = list(ARGS.sites)
    if ARGS.from_fmhy:
        sys_hosts = os.path.join(HERE, "fmhy_hosts.txt")
        with open(sys_hosts, encoding="utf-8") as f:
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
                rec = await asyncio.wait_for(mine(browser, domain), ARGS.per_site_seconds)
            except asyncio.TimeoutError:
                rec = {"domain": domain, "result": "timeout"}
            except Exception as e:
                rec = {"domain": domain, "result": "error: " + str(e)[:110]}
            with open(OUT, "a", encoding="utf-8") as f:
                f.write(json.dumps(rec) + "\n")
            done += 1
            print(f"[{done}/{len(domains)}] {domain}: {rec.get('result')}"
                  + ((" -> " + rec["stream"][:70]) if rec.get("stream") else ""), flush=True)

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        await asyncio.gather(*[one(browser, d) for d in domains])
        await browser.close()


asyncio.run(main())
