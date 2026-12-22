// Book Reader desktop shell for macOS.
//
// The app itself already builds as a static web bundle (`expo export --platform web`). A browser could not
// run it from `file://` because the bundle uses root-relative asset paths, and the catalogue's providers
// need the local stream proxy the web build already expects. So the desktop shell:
//
//   1. serves `web/` (the exported bundle) from a loopback HTTP server,
//   2. starts the same stream proxy (`proxy.cjs`, bundled from `tools/web-proxy/server.ts`) on loopback,
//   3. opens a BrowserWindow at the local URL with `?proxy=` pointing at that proxy.
//
// Nothing here is on the archive/TMDB paths themselves: it is only a way to launch the existing web build
// without a terminal. On a Mac the user downloads the .dmg from GitHub Releases, drags the app to
// Applications, and double-clicks it.

const { app, BrowserWindow, shell } = require('electron');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

const DEFAULT_PROXY_PORT = 8090;

let staticServer = null;
let staticPort = 0;
let proxyPort = 0;
let bootPromise = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function webRoot() {
  // CI copies the Expo export to `desktop/web`. Running from the repo checkout without that step can
  // still use the root `dist/` folder.
  const bundled = path.join(__dirname, 'web');
  if (fs.existsSync(path.join(bundled, 'index.html'))) return bundled;
  return path.join(__dirname, '..', 'dist');
}

function startStaticServer(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        if (!rel) rel = 'index.html';
        const rootResolved = path.resolve(root);
        let file = path.resolve(rootResolved, rel);
        if (file !== rootResolved && !file.startsWith(rootResolved + path.sep)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        let stat = null;
        try {
          stat = fs.statSync(file);
        } catch {
          stat = null;
        }
        if (!stat || !stat.isFile()) {
          // Expo Router routes are client-side paths. A missing file with an extension (or a missing
          // bundle asset) is a real 404; everything else falls back to the single-page shell.
          const looksLikeAsset = !!path.extname(rel) || rel.startsWith('_expo/');
          if (looksLikeAsset) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          file = path.join(rootResolved, 'index.html');
          try {
            stat = fs.statSync(file);
          } catch {
            stat = null;
          }
          if (!stat || !stat.isFile()) {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
        }
        const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': type,
          'Cache-Control': rel.startsWith('_expo/') ? 'public, max-age=31536000, immutable' : 'no-cache',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(file).pipe(res);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: typeof address === 'object' && address ? address.port : 0 });
    });
  });
}

function canListen(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function proxyHealthy(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 800 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startBundledProxy(port) {
  const bundle = path.join(__dirname, 'proxy.cjs');
  if (!fs.existsSync(bundle)) {
    console.log('[desktop] proxy.cjs is missing; streaming providers will fall back to the browser path');
    return 0;
  }
  process.env.PORT = String(port);
  process.env.HOST = '127.0.0.1';
  try {
    // proxy.cjs is `tools/web-proxy/server.ts` bundled to CommonJS. It reads PORT at require time and
    // starts listening immediately; it shares this Electron main process, so no extra Node install is
    // needed on the Mac.
    require(bundle);
  } catch (e) {
    console.log('[desktop] stream proxy failed to start: ' + (e instanceof Error ? e.message : String(e)));
    return 0;
  }
  for (let i = 0; i < 30; i++) {
    if (await proxyHealthy(port)) return port;
    await sleep(100);
  }
  console.log('[desktop] stream proxy did not answer at 127.0.0.1:' + port);
  return 0;
}

async function startProxy() {
  // Prefer the app's default port so a reload (which loses the query string) still finds the proxy.
  if (await canListen(DEFAULT_PROXY_PORT)) return startBundledProxy(DEFAULT_PROXY_PORT);
  // 8090 is busy: if it is already a working proxy (for example one started by `npm run web`), reuse it.
  if (await proxyHealthy(DEFAULT_PROXY_PORT)) {
    console.log('[desktop] reusing the proxy already listening on 8090');
    return DEFAULT_PROXY_PORT;
  }
  // A different program owns 8090; pick a free loopback port and tell the page about it via `?proxy=`.
  const port = await freePort();
  return startBundledProxy(port);
}

function ensureServers() {
  if (bootPromise) return bootPromise;
  bootPromise = (async () => {
    const started = await startStaticServer(webRoot());
    staticServer = started.server;
    staticPort = started.port;
    proxyPort = await startProxy();
    console.log(
      '[desktop] web http://127.0.0.1:' + staticPort + (proxyPort ? ' · proxy ' + proxyPort : ' · proxy off'),
    );
    return { staticPort, proxyPort };
  })();
  return bootPromise;
}

async function createWindow() {
  let ports;
  try {
    ports = await ensureServers();
  } catch (e) {
    console.error('[desktop] could not start local servers', e);
    app.quit();
    return;
  }
  const proxyQuery = ports.proxyPort ? '?proxy=' + encodeURIComponent('http://127.0.0.1:' + ports.proxyPort) : '';
  const win = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 420,
    minHeight: 620,
    backgroundColor: '#0F1013',
    title: 'Book Reader',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  // External links open in the Mac's browser; the window itself only ever shows the local app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const local = 'http://127.0.0.1:' + ports.staticPort;
    if (url.startsWith(local)) return;
    event.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  await win.loadURL('http://127.0.0.1:' + ports.staticPort + '/' + proxyQuery);
}

app.whenReady().then(() => {
  void createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) void createWindow();
});

app.on('before-quit', () => {
  try {
    staticServer?.close();
  } catch {
    // already closed
  }
});
