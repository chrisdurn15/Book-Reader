# web-proxy

A local HTTP proxy that lets the **web build** (Windows, or a Mac in Safari) stream the catalogue. It is a
development tool and lives in its own directory: the app never imports it, and it is not part of any phone build.

## Why it exists

Measured with `curl`, not assumed:

| Host | `Access-Control-Allow-Origin` |
| --- | --- |
| `vidlink.pro` (API) | **none** |
| `vixsrc.to` (API) | **none** |
| `enc-dec.app`, `db.wecollege.net` (TMDB mirror), `archive.org`, `iptv-org` | `*` |

A browser is *required* to refuse the two with no header, and their CDNs additionally want a `Referer`, which is a
forbidden header a page cannot set. So there is no client-side fix — either something server-side does the fetching,
or the catalogue cannot play in a browser at all.

This proxy is that something. It runs the app's own resolver (imported from
`src/services/videoSearch/resolvers.ts`, which has no imports and so is loadable by Node) and rewrites the stream
through itself, attaching the headers the browser is not allowed to send.

## Running it

Needs Node 22.6+ for `--experimental-strip-types` (it imports a `.ts` file). No dependencies, nothing to install.

One command, both processes — the proxy starts with the web app and stops with it:

```bash
npm run web
```

That is `node tools/web-proxy/dev.mjs`, which spawns the proxy and `expo start --web` together, forwards
your arguments (`npm run web -- --clear`), and takes the proxy down when Expo exits. If 8090 is already
taken the proxy exits and the app still runs — fewer providers, not a broken screen.

The two halves can still be run separately:

```bash
npm run proxy   # node --experimental-strip-types tools/web-proxy/server.ts
npm run web:app # expo start --web
```

**A proxy left over from an earlier session is reused, not fought with.** On Windows a forcibly closed
terminal can leave the proxy running, and a second one would die on `EADDRINUSE`; `dev.mjs` asks
`/health` first and says so instead. To stop a lingering one:

```powershell
Get-NetTCPConnection -LocalPort 8090 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

**No environment variable is needed.** The web build assumes `http://localhost:8090` and proves it by asking; if
nothing is listening the request fails, the app falls back to its old behaviour, and the screen says the proxy did not
answer. The variable was required in the first version and that was a mistake: `EXPO_PUBLIC_*` is inlined at build
time, so "did this build get the variable?" became an invisible difference between two identical-looking builds — and
the failure was reported as a CORS problem.

Overrides, for when 8090 is taken:

- `EXPO_PUBLIC_STREAM_PROXY=http://host:port npx expo start --web` — at build time, or
- `http://localhost:8081/?proxy=http://host:port` — at run time, no rebuild.

Port and bind address: `PORT` (default 8090) and `HOST` (default `127.0.0.1`).

## Routes

| Route | Purpose |
| --- | --- |
| `GET /health` | `{ ok, providers, port }` — use it to check the proxy is up |
| `GET /resolve?page=<episode page>` | the stream, resolved server-side; returns `{ url, kind, provider }` |
| `GET /playlist?url=…&ref=…` | an HLS playlist with **every** URL rewritten through `/media` or `/playlist` |
| `GET /media?url=…&ref=…` | the bytes, with `Referer` and `Range` passed through |

`Range` passthrough is what makes a video scrubbable rather than play-from-the-start.

> **Note:** `tools/` is excluded from the app's `tsconfig.json`, the same way `server` already is. This is a Node
> script for a desktop, not app code, and the gate that matters — `npx tsc --noEmit` over `src/` — must stay at zero
> errors. It has no `@types/node` and does not need them.

## What this does and does not fix

- **Windows (Edge/Chrome):** everything, now that the web build has its own player. The proxy solves the transport
  (CORS + `Referer`) and `hls.js`, added to the web bundle only, supplies the HLS decoder Edge and Chrome lack. See
  `src/services/videoSearch/webPlayer.ts`.
- **Mac (Safari):** everything, and by a shorter route — Safari decodes HLS natively, so `WebPlayer` hands it the
  playlist directly and `hls.js` is never constructed.
- **Phones:** unaffected. `usePlayer.ts` (native) is a re-export of `expo-video`'s hook; `usePlayer.web.ts` is the only
  path to `hls.js`. Verified by exporting both: the iOS bundle contains no `hls.js` markers at all.

## Security

This is a **local development tool**, not a service. `/media` will fetch any URL it is given, which makes it an open
relay for anything that can reach it. It binds to `127.0.0.1` for that reason. Only change `HOST` on a network you
control, and stop it when you are done.

It also carries no credentials and logs only `provider → kind → tmdb id` lines, which is the same information the app
already prints to its own console.
