// Package the desktop shell for macOS with @electron/packager.
//
// This works from Linux, unlike electron-builder's macOS targets, which is what lets the GitHub
// workflow avoid the currently unreliable GitHub-hosted macOS runner pool. @electron/packager
// creates unsigned .app bundles; the workflow then ad-hoc signs them with `rcodesign` before zipping.
const fs = require('node:fs');
const path = require('node:path');
const { packager } = require('@electron/packager');

// `ELECTRON_VERSION` and `PACKAGED_DIR` let the workflow build a second, legacy variant without touching
// the default modern build. Electron 37 is the last version that runs on macOS 11 (Big Sur); Electron 45
// requires macOS 13 or later.
const electronVersion = process.env.ELECTRON_VERSION || require('electron/package.json').version;
const out = path.join(__dirname, process.env.PACKAGED_DIR || 'packaged');

async function main() {
  const icon = path.join(__dirname, 'icon.icns');
  for (const arch of ['arm64', 'x64']) {
    const appPaths = await packager({
      dir: __dirname,
      name: 'Book Reader',
      platform: 'darwin',
      arch,
      out,
      overwrite: true,
      asar: true,
      prune: true,
      electronVersion,
      appBundleId: 'com.chrisdurnien.bookreader.desktop',
      appCategoryType: 'public.app-category.entertainment',
      icon: fs.existsSync(icon) ? icon : undefined,
      ignore: [
        /^\/node_modules($|\/)/,
        /^\/packaged($|\/)/,
        /^\/packaged-macos11($|\/)/,
        /^\/release($|\/)/,
        /^\/web\/?\.map$/,
        /^\/icon\.icns$/,
        /^\/make-icon\.cjs$/,
        /^\/package-mac\.cjs$/,
        /^\/electron-builder\.yml$/,
        /^\/package-lock\.json$/,
        /^\/README\.md$/,
      ],
    });
    console.log('[desktop] packaged ' + arch + ' (electron ' + electronVersion + '): ' + appPaths.join(', '));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
