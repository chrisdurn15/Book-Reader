import type { ExpoConfig } from '@expo/config-types';
import {
  AndroidConfig,
  withDangerousMod,
  withInfoPlist,
  withAndroidManifest,
} from 'expo/config-plugins';
import path from 'path';
import fs from 'fs';

const MODULE_NAME = 'FMHYBoot';

/**
 * The native source tree shipped by this plugin. SDK 58 auto-compiles Kotlin/
 * Swift (one folder per platform) once the files are written into the generated project.
 */
const NATIVE_DIRS = {
  ios: path.join(__dirname, 'ios'),
  android: path.join(__dirname, 'android'),
};

/**
 * Resolves the Kotlin namespace for this project's generated Android module.
 * Prebuilt Expo apps (app.json) generate `com.host.exp.exponent.modules.generated`
 * as their default namespace.
 */
export function androidNamespace(): string {
  return 'com.host.exp.exponent.modules.generated';
}

/**
 * Resolves the Swift module name for this project's generated iOS app.
 * CNG templates use `ExponentApp` as the module name.
 */
export function swiftModuleName(): string {
  return 'ExponentApp';
}

/**
 * Ships the FMHYBoot native sources into the generated project. SDK 58's Gradle
 * (Android) auto-discovers Kotlin `subprojects`, and Xcode (iOS) auto-adds Swift
 * files, so no manual compile config is needed.
 */
export function withFmhyBootSources(config: ExpoConfig): ExpoConfig {
  // Config plugins MUST be synchronous: Expo's getConfig calls withConfigPlugins
  // and immediately serializes the result without awaiting it. withDangerousMod
  // runs the async mod callback but returns the config synchronously, so this
  // wrapper is sync and returns ExpoConfig (not Promise<ExpoConfig>).
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const projectRoot = path.resolve(modConfig.modRequest.projectRoot);
      const dest = path.resolve(projectRoot, 'ios');
      for (const file of fs.readdirSync(NATIVE_DIRS.ios)) {
        if (!file.endsWith('.swift') && !file.endsWith('.swiftdeps')) continue;
        const target = path.resolve(dest, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(NATIVE_DIRS.ios, file), target);
      }
      return modConfig;
    },
  ]);
}

/**
 * Registers the FMHYBoot native module in the GeneratedPluginRegistry produced by
 * CNG. iOS: inject into AppDelegate's didFinishLaunching. Android: inject into
 * MainApplication/MainActivity onCreate.
 */
export function withFmhyBootRegistration(config: ExpoConfig): ExpoConfig {
  // Sync: withDangerousMod runs the async mod callback but returns the config
  // synchronously (see withFmhyBootSources).
  return withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const projectRoot = path.resolve(modConfig.modRequest.projectRoot);
      const appDelegatePath = path.resolve(projectRoot, 'ios', 'AppDelegate.swift');
      if (!fs.existsSync(appDelegatePath)) return modConfig;

      let content = fs.readFileSync(appDelegatePath, 'utf8');
      const importLine = 'import GeneratedPluginRegistry';
      if (!content.includes(importLine)) {
        content = importLine + '\n' + content;
      }
      const registrationLine = [
        '// FMHYBoot native module registration (injected by the fmhy-extractor boot plugin).',
        'GeneratedPluginRegistry.registerGeneratedModule(FmhyBootModule.self)',
      ].join('\n');
      const marker = 'return super.application(application, didFinishLaunchingWithOptions: launchOptions)';
      if (content.includes(marker) && !content.includes(registrationLine)) {
        content = content.replace(marker, registrationLine + '\n    ' + marker);
      }
      fs.writeFileSync(appDelegatePath, content);
      return modConfig;
    },
  ]);
}

/**
 * Registers the FMHYBoot native module and ships its native sources.
 */
export const withFmhyBootModule = (config: ExpoConfig): ExpoConfig =>
  withFmhyBootSources(config);

/**
 * Adds background task + internet permissions so the spawned extractor (which
 * drives a headless Playwright browser) can run.
 */
export function withFmhyBootPermissions(config: ExpoConfig): ExpoConfig {
  // Sync: withAndroidManifest / withInfoPlist return the config synchronously.
  const android = withAndroidManifest(config, (config) => {
    AndroidConfig.Permissions.ensurePermissions(config.modResults, [
      'android.permission.INTERNET',
      'android.permission.ACCESS_NETWORK_STATE',
    ]);
    return config;
  });
  const info = withInfoPlist(android, (config) => {
    // expo-background-task requires UIBackgroundModes to contain "processing" and the task
    // identifier to be declared in BGTaskSchedulerPermittedIdentifiers. Note that Expo's own
    // exception text says `process`, which is a typo in the native module; the real check is
    // `taskManager.hasBackgroundModeEnabled("processing")` in BackgroundTaskModule.swift.
    const currentBackgroundModes = config.modResults.UIBackgroundModes ?? [];
    if (!currentBackgroundModes.includes('processing')) {
      config.modResults.UIBackgroundModes = [...currentBackgroundModes, 'processing'];
    }
    const identifiers = config.modResults.BGTaskSchedulerPermittedIdentifiers ?? [];
    const backgroundTaskId = 'com.expo.modules.backgroundtask.processing';
    if (!identifiers.includes(backgroundTaskId)) {
      config.modResults.BGTaskSchedulerPermittedIdentifiers = [...identifiers, backgroundTaskId];
    }
    return config;
  });
  return info;
}

export { MODULE_NAME };
