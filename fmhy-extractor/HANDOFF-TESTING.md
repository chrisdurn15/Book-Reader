# Test on your iPhone (via TestFlight / EAS)

> **STALE (kept for history).** `with-fmhy-boot-plugin` and its `config.js` are gone from this repo,
> so the slug/credentials saga below no longer applies. See `../HANDOFF.md` for the current state.

## Current status

- **Slug error FIXED.** The bug was: `fmhy-extractor/with-fmhy-boot-plugin/config.js` was a
  stale async-generated file. Node loaded `config.js` (not `config.ts`) because `with-fmhy-boot.js`
  does `require('./config')`. Expo's config plugins must be synchronous; the async `config.js`
  returned a Promise, which serialized to `{}` and dropped `slug` → `"slug" is required`.
- **Fix:** regenerated `config.js` from the already-correct `config.ts` (all `with*` mods are now
  synchronous). Verified: `npx expo config` passes with `slug: 'BookReader'`.
- Committed as `7aceea6` "Fix fmhy boot plugin: regenerate config.js as synchronous".

## EAS build fails on credentials (separate, expected)

`npx eas-cli@latest build --profile development --platform ios` now passes config validation, but
then fails:

    Failed to set up credentials.
    You're in non-interactive mode. EAS CLI couldn't find any credentials suitable for internal distribution.

This is **NOT** your plugin. EAS needs a real terminal (TTY) to prompt for the signing credentials
before building. Run this command yourself in an interactive terminal (Git Bash, PowerShell, or your
phone's terminal) — I can't do it from here because there's no TTY.

```bash
npx eas-cli@latest build --profile development --platform ios
```

You're already logged in (`~/.expo/state.json`, username `blormf`). If it still can't find a
device credential, run `npx eas-cli@latest account login` first.

## Why not `eas build` (bare)?

EAS Cloud builds (the `build` command) can't sign with your Apple Developer account directly — that
requires `eas submit` (App Store) or a local device build. For **internal testing on your iPhone**,
the `development` profile is correct: EAS builds a development-client app and you install it via
TestFlight (internal testing) or the Expo Development Build link.

## After the build

1. EAS builds the app (takes a few minutes on first build).
2. You get a download link → install via TestFlight (internal distribution, `distribution: internal`).
3. Open the app, switch to the **video** tab → the FMHYBoot native module boots and the extractor
   spawns on your machine, exposing the JSON API on `127.0.0.1:8799`.

## If the native module isn't recognized

The `with-fmhy-boot-plugin` uses `withDangerousMod` to inject `GeneratedPluginRegistry.registerGeneratedModule(FmhyBootModule.self)` into the AppDelegate and ship the native sources. If you see an
"unknown native module" error, the plugin's `ios/` and `android/` native folders must be present in
the generated project (they're copied by the plugin). Re-run the build after confirming the folders
exist in `fmhy-extractor/with-fmhy-boot-plugin/ios/` and `/android/`.
