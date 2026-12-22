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
| Apple Silicon (M1, M2, M3, M4) | `BookReader-1.0.0-arm64.dmg` |
| Intel | `BookReader-1.0.0-x64.dmg` |

Open the `.dmg`, drag **Book Reader** into **Applications**, and launch it from there. A `.zip` of the app is
also attached to the release.

You can also run the workflow by hand from **GitHub → Actions → Desktop macOS build → Run workflow**. A
workflow artifact is uploaded even when the run is not on `main`, but only `main` updates the rolling release.

## First launch on macOS

The build is **unsigned** because this repository has no Apple Developer certificate. macOS may refuse the
first launch. This is expected, not a broken download:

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
rm -rf web && mkdir web && cp -R ../dist/. web/
npm run dist:mac
```

The installers are written to `desktop/release/`.
