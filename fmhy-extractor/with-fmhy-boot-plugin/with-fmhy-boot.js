/**
 * Runtime entry for the fmhy-extractor boot config plugin.
 *
 * Expo loads a local config plugin by requiring the path listed in app.json's
 * `plugins` array. config.ts holds the logic (the async `with*` mods) but the
 * native sources live next to it, so the package.json `main` points here. This
 * entry chains every mod into a single function so `require('with-fmhy-boot')`
 * returns a valid config-plugin function.
 */
module.exports = async (config) => {
  const { withFmhyBootSources, withFmhyBootRegistration, withFmhyBootPermissions } =
    require('./config');
  let c = config;
  c = await withFmhyBootSources(c);
  c = await withFmhyBootRegistration(c);
  c = await withFmhyBootPermissions(c);
  return c;
};
