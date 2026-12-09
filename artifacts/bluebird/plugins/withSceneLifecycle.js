/**
 * Adopts the UIScene life cycle using Expo's own scene delegate
 * (`ExpoAppSceneDelegate`, shipped in expo 57, exposed to Objective-C as
 * `EXExpoAppSceneDelegate`).
 *
 * iOS 27 refuses to launch apps built with the iOS 27 SDK that still use the
 * app-delegate-only life cycle ("UIScene life cycle is required for apps built
 * with this SDK"). The Expo SDK 57 template doesn't opt in yet, so this plugin
 * does, on every prebuild:
 *
 *  1. Info.plist: a single-window UIApplicationSceneManifest whose scene
 *     delegate is EXExpoAppSceneDelegate.
 *  2. AppDelegate.swift: conforms to ExpoReactNativeFactoryProvider and no
 *     longer creates the window or starts React Native itself; the scene
 *     delegate does that from the connecting scene and forwards URL, universal
 *     link, user-activity, life-cycle and quick-action events back to this
 *     AppDelegate (and to RCTLinkingManager, without duplicates).
 *
 * Scenes exist since iOS 13, so the deployment target (iOS 17) is unaffected.
 * The plugin is idempotent and fails the prebuild, rather than producing an
 * app that crashes at launch, if the template no longer matches.
 */
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const SCENE_DELEGATE_CLASS = 'EXExpoAppSceneDelegate';
const MARKER = '// [withSceneLifecycle]';

const CLASS_DECLARATION = /class AppDelegate: ExpoAppDelegate(?:, ExpoReactNativeFactoryProvider)? \{/;
const WINDOW_START = /\n#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\(\n\s*withModuleName: "main",\n\s*in: window,\n\s*launchOptions: launchOptions\)\n#endif\n/;

function applySceneManifest(infoPlist) {
  return {
    ...infoPlist,
    UIApplicationSceneManifest: {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: SCENE_DELEGATE_CLASS,
          },
        ],
      },
    },
  };
}

function applySceneAppDelegate(contents) {
  if (contents.includes(MARKER)) return contents;

  if (!CLASS_DECLARATION.test(contents)) {
    throw new Error('withSceneLifecycle: AppDelegate no longer declares `class AppDelegate: ExpoAppDelegate`.');
  }
  if (!WINDOW_START.test(contents)) {
    throw new Error(
      'withSceneLifecycle: AppDelegate no longer creates the window and starts React Native as expected; '
      + 'update the plugin for the new Expo template.',
    );
  }

  return contents
    .replace(CLASS_DECLARATION, 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {')
    .replace(
      WINDOW_START,
      `\n    ${MARKER} The window is created and React Native is started by\n`
      + `    // ${SCENE_DELEGATE_CLASS} (ExpoAppSceneDelegate) when the scene connects.\n`,
    );
}

function withSceneLifecycle(config) {
  config = withInfoPlist(config, (mod) => {
    mod.modResults = applySceneManifest(mod.modResults);
    return mod;
  });
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== 'swift') {
      throw new Error('withSceneLifecycle: only the Swift AppDelegate is supported.');
    }
    mod.modResults.contents = applySceneAppDelegate(mod.modResults.contents);
    return mod;
  });
  return config;
}

module.exports = withSceneLifecycle;
module.exports.applySceneManifest = applySceneManifest;
module.exports.applySceneAppDelegate = applySceneAppDelegate;
module.exports.SCENE_DELEGATE_CLASS = SCENE_DELEGATE_CLASS;
