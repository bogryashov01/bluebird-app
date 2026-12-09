import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const plugin = require('../plugins/withSceneLifecycle.js');

// The Expo SDK 57 template AppDelegate (expo/template.tgz), the input prebuild hands the plugin.
const TEMPLATE_APP_DELEGATE = `internal import Expo
import React
import ReactAppDependencyProvider

@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ExpoReactNativeFactoryDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = ExpoReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  // Linking API
  public override func application(
    _ app: UIApplication,
    open url: URL,
    options: [UIApplication.OpenURLOptionsKey: Any] = [:]
  ) -> Bool {
    return super.application(app, open: url, options: options) || RCTLinkingManager.application(app, open: url, options: options)
  }

  // Universal Links
  public override func application(
    _ application: UIApplication,
    continue userActivity: NSUserActivity,
    restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void
  ) -> Bool {
    let result = RCTLinkingManager.application(application, continue: userActivity, restorationHandler: restorationHandler)
    return super.application(application, continue: userActivity, restorationHandler: restorationHandler) || result
  }
}
`;

test('the AppDelegate hands window creation to Expo\'s scene delegate and keeps every override', () => {
  const output = plugin.applySceneAppDelegate(TEMPLATE_APP_DELEGATE);
  assert.match(output, /class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider \{/);
  assert.doesNotMatch(output, /UIWindow\(frame:/);
  assert.doesNotMatch(output, /startReactNative/);
  // The factory is still created at launch; the scene delegate reads it from the provider.
  assert.match(output, /reactNativeFactory = factory/);
  assert.match(output, /var window: UIWindow\?/);
  assert.match(output, /return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)/);
  // Linking and universal-link overrides are untouched (the scene delegate forwards to them).
  assert.match(output, /RCTLinkingManager\.application\(app, open: url, options: options\)/);
  assert.match(output, /RCTLinkingManager\.application\(application, continue: userActivity/);
});

test('the plugin is idempotent', () => {
  const once = plugin.applySceneAppDelegate(TEMPLATE_APP_DELEGATE);
  assert.equal(plugin.applySceneAppDelegate(once), once);
  const plist = plugin.applySceneManifest({ CFBundleName: 'Bluebird' });
  assert.deepEqual(plugin.applySceneManifest(plist), plist);
});

test('an unexpected AppDelegate fails the prebuild instead of shipping an app that crashes on iOS 27', () => {
  assert.throws(() => plugin.applySceneAppDelegate('class AppDelegate: UIResponder {}'), /withSceneLifecycle/);
  const changedStart = TEMPLATE_APP_DELEGATE.replace('withModuleName: "main"', 'withModuleName: "other"');
  assert.throws(() => plugin.applySceneAppDelegate(changedStart), /withSceneLifecycle/);
});

test('Info.plist declares one window scene backed by Expo\'s scene delegate and keeps other keys', () => {
  const plist = plugin.applySceneManifest({ CFBundleName: 'Bluebird', UIBackgroundModes: ['remote-notification'] });
  assert.equal(plist.CFBundleName, 'Bluebird');
  assert.deepEqual(plist.UIBackgroundModes, ['remote-notification']);
  assert.deepEqual(plist.UIApplicationSceneManifest, {
    UIApplicationSupportsMultipleScenes: false,
    UISceneConfigurations: {
      UIWindowSceneSessionRoleApplication: [
        { UISceneConfigurationName: 'Default Configuration', UISceneDelegateClassName: 'EXExpoAppSceneDelegate' },
      ],
    },
  });
});

test('the scene delegate class exists in the installed Expo SDK and the plugin is registered', () => {
  const sceneDelegate = readFileSync(require.resolve('expo/ios/AppDelegates/ExpoAppSceneDelegate.swift'), 'utf8');
  assert.match(sceneDelegate, /@objc\(EXExpoAppSceneDelegate\)/);
  assert.match(sceneDelegate, /open class ExpoAppSceneDelegate: UIResponder, UIWindowSceneDelegate/);
  const provider = readFileSync(require.resolve('expo/ios/AppDelegates/ExpoReactNativeFactoryProvider.swift'), 'utf8');
  assert.match(provider, /var reactNativeFactory: RCTReactNativeFactory\? \{ get \}/);
  assert.match(provider, /return "main"/);

  const app = JSON.parse(readFileSync(resolve(projectRoot, 'app.json'), 'utf8')).expo;
  assert.ok(app.plugins.includes('./plugins/withSceneLifecycle'));
  assert.equal(app.ios.bundleIdentifier, 'com.bluebirdjets.app');
  assert.ok(existsSync(resolve(projectRoot, 'plugins/withSceneLifecycle.js')));
});
