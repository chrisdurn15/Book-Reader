"""Dump the curated (bold) links on fmhy.net/video, by section, as JSON.

    python list_sites.py            -> fmhy_sites.json next to this file
    python list_sites.py --print    -> also print the hosts in the streaming sections

The app reads the same page (src/services/videoSearch/fmhySources.ts); this exists so the mining
scripts can be pointed at the same universe of sites, and at sections the app does not search.
"""
import argparse, json, os, re
from playwright.sync_api import sync_playwright

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
HERE = os.path.dirname(os.path.abspath(__file__))
# The sections the app searches, plus the TV list, which carries shows like the one being mined.
DEFAULT_SECTIONS = ["stream-aggregators", "p-stream-forks", "dedicated-server", "multi-server", "tv-streaming"]
BLOCKED = ["github.com", "youtube.com", "twitch.tv", "reddit.com", "justwatch.com", "pluto.tv",
           "tubitv.com", "plex.tv", "amazon.com", "fmhy.net", "imdb.com"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sections", default=",".join(DEFAULT_SECTIONS))
    ap.add_argument("--print", action="store_true")
    args = ap.parse_args()
    wanted = [s.strip() for s in args.sections.split(",") if s.strip()]

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_context(user_agent=UA).new_page()
        page.goto("https://fmhy.net/video", wait_until="domcontentloaded", timeout=90000)
        page.wait_for_timeout(6000)
        data = page.evaluate("""(sections) => {
          const out = [];
          for (const h of document.querySelectorAll('h2[id], h3[id]')) {
            if (!sections.includes(h.id)) continue;
            const links = [];
            for (let el = h.nextElementSibling; el && !/^H[23]$/.test(el.tagName); el = el.nextElementSibling) {
              for (const li of el.querySelectorAll('li')) {
                const anchors = li.querySelectorAll('a[href^="http"]');
                const a = anchors[0];
                if (!a) continue;
                // The first link of an entry is the site; the rest are its mirrors.
                links.push({
                  href: a.href,
                  text: (a.textContent || '').trim().slice(0, 80),
                  mirrors: anchors.length - 1,
                  first_in_item: true,
                });
              }
            }
            if (links.length) out.push({ id: h.id, title: (h.textContent || '').trim(), links });
          }
          return out;
        }""", wanted)
        browser.close()

    path = os.path.join(HERE, "fmhy_sites.json")
    json.dump(data, open(path, "w", encoding="utf-8"), indent=1)

    hosts = []
    for sec in data:
        if sec["id"] not in wanted:
            continue
        # The first link of each list item is the site; the ones after it are its mirrors.
        for link in sec["links"]:
            host = re.sub(r"^https?://([^/]+).*", r"\1", link["href"]).lower().replace("www.", "")
            if host in hosts:
                continue
            if any(host == b or host.endswith("." + b) for b in BLOCKED):
                continue
            if link.get("first_in_item", True):
                hosts.append(host)
    hosts = sorted(set(hosts))
    # Plain newline-separated text: mine_sites.py --from-fmhy reads it back as words.
    with open(os.path.join(HERE, "fmhy_hosts.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(hosts) + "\n")
    print(f"{len(hosts)} sites in {','.join(wanted)} -> {path}")
    if args.print:
        print(" ".join(hosts))


main()
