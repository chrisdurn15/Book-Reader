/**
 * Runtime entry for the fmhy-extractor boot config plugin.
 *
 * Expo loads a local config plugin by requiring the path listed in app.json's
 * `plugins` array. config.ts holds the logic (the async `with*` mods) but the
 * native sources live next to it, so the package.json `main` points here. This
 * entry chains every mod into a single function so `require('with-fmhy-boot')`
 * returns a valid config-plugin function.
 */
module.exports = function (config) {
  // MUST be synchronous. Expo's config plugins run inside getConfig and the result is
  // serialized without awaiting. This entry is `async`, so the wrapper returns a Promise
  // (not the config); withPlugins can't await it, so the slug is lost when serialized to {}.
  const { withFmhyBootSources, withFmhyBootRegistration, withFmhyBootPermissions } =
    require('./config');
  let c = config;
  c = withFmhyBootSources(c);
  c = withFmhyBootRegistration(c);
  c = withFmhyBootPermissions(c);
  return c;
};
