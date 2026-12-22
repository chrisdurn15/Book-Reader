# Book Reader for macOS

A double-clickable Mac app, so the web build no longer needs a terminal, `npm run web`, or a separately
running proxy.

## Get it from GitHub

The workflow `.github/workflows/desktop-mac.yml` builds the app on every push to `main` and publishes it to
the rolling release:

**https://github.com/chrisdurn15/Book-Reader/releases/tag/desktop-latest**

Download the file for your Mac:

| Mac | File |
| --- | --- |
| macOS 13+, Apple Silicon (M1, M2, M3, M4) | `BookReader-1.0.0-arm64.zip` |
| macOS 13+, Intel | `BookReader-1.0.0-x64.zip` |
| macOS 11 Big Sur / 12 Monterey, Apple Silicon | `BookReader-1.0.0-macos11-arm64.zip` |
| macOS 11 Big Sur / 12 Monterey, Intel | `BookReader-1.0.0-macos11-x64.zip` |

**macOS 11.0.1 (Big Sur): use a `-macos11` zip.** Electron 38 and newer require macOS 12, and Electron 44+
requires macOS 13, so the regular build uses Electron 45 (macOS 13+) while the `-macos11` builds use Electron
37.10.3 — the last Electron release that supports macOS 11. Electron 37 is end-of-life, so it no longer gets
security patches; it is offered only for machines that cannot run a newer Electron.

Unzip the download, drag **Book Reader** into **Applications**, and launch it from there.

The zips are built on the Linux runner with `@electron/packager` rather than on a GitHub-hosted macOS runner:
in late 2026 macOS runners have been sitting queued until GitHub cancels them after ~15 minutes without
assigning a machine. Each `.app` is ad-hoc signed on Linux with `rcodesign` before zipping, so it launches on
both Apple Silicon and Intel Macs.

You can also run the workflow by hand from **GitHub → Actions → Desktop macOS build → Run workflow**. A
workflow artifact is uploaded even when the run is not on `main`, but only `main` updates the rolling release.

## First launch on macOS

The build is **ad-hoc signed** (no Apple Developer certificate). macOS may still refuse the first launch. This
is expected, not a broken download:

1. Right-click **Book Reader.app** → **Open** → **Open**.
2. Or open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway**.
3. If macOS says the app is damaged, run this once in Terminal:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/Book Reader.app"
   ```

Signing and notarizing properly only requires an Apple Developer ID certificate and adding the certificate to
the GitHub secrets later; the build configuration already skips signing when no certificate is present.

## What the desktop shell does

- Serves the exported Expo web build from a loopback HTTP server inside the app.
- Starts the same stream proxy the web build uses (`tools/web-proxy/server.ts`, bundled to `proxy.cjs`) so
  TMDB catalogue playback works without a separately started proxy.
- Opens the app in an Electron window; external links open in the default browser.
- Internet Archive and other direct-stream content play directly; the proxy is only needed for provider
  streams that cannot be reached from a browser's same-origin rules.

## Build locally on a Mac

```bash
npm ci
npx expo export --platform web
cd desktop
npm ci
npm run build:proxy
npm run build:icon
rm -rf web && mkdir web && cp -R ../dist/. web/
npm run package:mac
```

That produces unsigned `.app` bundles in `desktop/packaged/` using the Electron in `package.json`. To create the
macOS 11 Big Sur variant locally:

```bash
ELECTRON_VERSION=37.10.3 PACKAGED_DIR=packaged-macos11 npm run package:mac
```

On a Mac with a Developer ID certificate, `npm run dist:mac` still builds `.dmg`/`.zip` installers into
`desktop/release/` via electron-builder.
