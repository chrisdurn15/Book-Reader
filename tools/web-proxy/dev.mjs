#!/usr/bin/env node
/**
 * `npm run web` — the web app and its stream proxy from one command.
 *
 * The proxy is only needed by the browser (see `src/services/videoSearch/webProxy.ts`): the providers
 * send no CORS header and their CDNs want a Referer, which a page may not set. A phone has neither
 * rule, so nothing here runs for `expo start`.
 *
 * Two processes, one terminal. Deliberately not Metro middleware: that would mean one process and one
 * port, but it also means `server.ts` has to stop being a standalone server and start exporting a
 * request handler, and Metro's `enhanceMiddleware` is a legacy hook — too much machinery for a dev
 * convenience. This script only spawns, forwards, and cleans up.
 *
 * If the proxy cannot start (8090 taken), the app keeps running and says so: `resolveViaProxy()` returns
 * null and playback falls through to the ordinary path, which is exactly what a proxy-less web build
 * does.
 */
import { spawn } from 'node:child_process';

const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

const children = [];
let shuttingDown = false;

function start(label, command, args, options = {}) {
  // No `shell: true` with an args array: Node deprecates that (the arguments are only concatenated).
  // The proxy is a real executable, so it is spawned directly; `npx` is a .cmd shim on Windows and is
  // passed as one command string instead.
  const child = Array.isArray(args)
    ? spawn(command, args, { cwd: ROOT, stdio: 'inherit', ...options })
    : spawn(command, { cwd: ROOT, stdio: 'inherit', ...options });
  children.push({ label, child });
  child.on('error', (err) => {
    console.error(`[dev] ${label} could not start: ${err.message}`);
  });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    if (label === 'app') {
      // Expo closing is the end of the session, so take the proxy with it.
      shutdown(code ?? 0);
      return;
    }
    // The proxy dying is not fatal: the web build runs without it, just with fewer providers.
    if (code) {
      console.warn(
        `[dev] proxy exited (${code}). The app keeps running without it — every provider that needs a`,
      );
      console.warn('[dev] Referer or CORS header will be skipped, and a dead 8090 may be the reason.');
    }
  });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (!child.killed) {
      try {
        child.kill();
      } catch {
        // already gone
      }
    }
  }
  process.exit(code);
}

/** One argument, safe to paste into a shell. */
function quote(arg) {
  return /^[\w@./:=-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const PORT = Number(process.env.PORT ?? 8090);

/**
 * Is a proxy already listening?
 *
 * This is not politeness: on Windows a force-killed parent leaves its children running, so the next
 * `npm run web` would spawn a second proxy that dies with EADDRINUSE and prints a stack trace. If one is
 * already up — from an earlier session, or from `npm run proxy` in another window — use it.
 */
async function proxyAlreadyRunning() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

console.log('[dev] proxy: node --experimental-strip-types tools/web-proxy/server.ts');
console.log('[dev] app:   npx expo start --web ' + process.argv.slice(2).join(' '));

// The flag silences Node's "this package has no type" warning: server.ts is an ES module and the
// repository's package.json is CommonJS by omission, which is not something to change for Expo's sake.
if (await proxyAlreadyRunning()) {
  console.log(`[dev] a proxy is already listening on :${PORT} — using it, not starting another.`);
} else {
  start('proxy', process.execPath, [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    '--experimental-strip-types',
    'tools/web-proxy/server.ts',
  ]);
}
// Quoted so an argument with a space survives the shell that runs the `npx` shim.
start('app', 'npx expo start --web ' + process.argv.slice(2).map(quote).join(' '), null, {
  shell: true,
});
