"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MODULE_NAME = exports.withFmhyBootModule = void 0;
exports.androidNamespace = androidNamespace;
exports.swiftModuleName = swiftModuleName;
exports.withFmhyBootSources = withFmhyBootSources;
exports.withFmhyBootRegistration = withFmhyBootRegistration;
exports.withFmhyBootPermissions = withFmhyBootPermissions;
const config_plugins_1 = require("expo/config-plugins");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const MODULE_NAME = 'FMHYBoot';
exports.MODULE_NAME = MODULE_NAME;
/**
 * The native source tree shipped by this plugin. SDK 58 auto-compiles Kotlin/
 * Swift (one folder per platform) once the files are written into the generated project.
 */
const NATIVE_DIRS = {
    ios: path_1.default.join(__dirname, 'ios'),
    android: path_1.default.join(__dirname, 'android'),
};
/**
 * Resolves the Kotlin namespace for this project's generated Android module.
 * Prebuilt Expo apps (app.json) generate `com.host.exp.exponent.modules.generated`
 * as their default namespace.
 */
function androidNamespace() {
    return 'com.host.exp.exponent.modules.generated';
}
/**
 * Resolves the Swift module name for this project's generated iOS app.
 * CNG templates use `ExponentApp` as the module name.
 */
function swiftModuleName() {
    return 'ExponentApp';
}
/**
 * Ships the FMHYBoot native sources into the generated project. SDK 58's Gradle
 * (Android) auto-discovers Kotlin `subprojects`, and Xcode (iOS) auto-adds Swift
 * files, so no manual compile config is needed.
 */
function withFmhyBootSources(config) {
    // Config plugins MUST be synchronous: Expo's getConfig calls withConfigPlugins
    // and immediately serializes the result without awaiting it. withDangerousMod
    // runs the async mod callback but returns the config synchronously, so this
    // wrapper is sync and returns ExpoConfig (not Promise<ExpoConfig>).
    return (0, config_plugins_1.withDangerousMod)(config, [
        'ios',
        async (modConfig) => {
            const projectRoot = path_1.default.resolve(modConfig.modRequest.projectRoot);
            const dest = path_1.default.resolve(projectRoot, 'ios');
            for (const file of fs_1.default.readdirSync(NATIVE_DIRS.ios)) {
                if (!file.endsWith('.swift') && !file.endsWith('.swiftdeps'))
                    continue;
                const target = path_1.default.resolve(dest, file);
                fs_1.default.mkdirSync(path_1.default.dirname(target), { recursive: true });
                fs_1.default.copyFileSync(path_1.default.join(NATIVE_DIRS.ios, file), target);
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
function withFmhyBootRegistration(config) {
    // Sync: withDangerousMod runs the async mod callback but returns the config
    // synchronously (see withFmhyBootSources).
    return (0, config_plugins_1.withDangerousMod)(config, [
        'ios',
        async (modConfig) => {
            const projectRoot = path_1.default.resolve(modConfig.modRequest.projectRoot);
            const appDelegatePath = path_1.default.resolve(projectRoot, 'ios', 'AppDelegate.swift');
            if (!fs_1.default.existsSync(appDelegatePath))
                return modConfig;
            let content = fs_1.default.readFileSync(appDelegatePath, 'utf8');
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
            fs_1.default.writeFileSync(appDelegatePath, content);
            return modConfig;
        },
    ]);
}
/**
 * Registers the FMHYBoot native module and ships its native sources.
 */
const withFmhyBootModule = (config) => withFmhyBootSources(config);
exports.withFmhyBootModule = withFmhyBootModule;
/**
 * Adds background task + internet permissions so the spawned extractor (which
 * drives a headless Playwright browser) can run.
 */
function withFmhyBootPermissions(config) {
    // Sync: withAndroidManifest / withInfoPlist return the config synchronously.
    const android = (0, config_plugins_1.withAndroidManifest)(config, (config) => {
        config_plugins_1.AndroidConfig.Permissions.ensurePermissions(config.modResults, [
            'android.permission.INTERNET',
            'android.permission.ACCESS_NETWORK_STATE',
        ]);
        return config;
    });
    const info = (0, config_plugins_1.withInfoPlist)(android, (config) => {
        // expo-background-task requires UIBackgroundModes to contain "processing" and the task
        // identifier to be declared in BGTaskSchedulerPermittedIdentifiers. Expo's exception text
        // says `process`, which is a typo: the native check is
        // `taskManager.hasBackgroundModeEnabled("processing")`.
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
