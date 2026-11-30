// Behavioral regression test for the Base-to-Plus checkout render loop
// ("Maximum update depth exceeded"). Renders the real
// app/membership/checkout.tsx with react-native-web in Chromium. Only the
// screen's direct boundaries are stubbed; the configuration stub returns a
// new object on every call, as the production resolver does.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');
const esbuild = createRequire(resolve(projectRoot, '../api-server/package.json'))('esbuild');
const checkoutPath = resolve(projectRoot, 'app/membership/checkout.tsx');
const stubsPath = resolve(here, 'membership-checkout-render/stubs.tsx');

// Imports of checkout.tsx replaced by stubs. All other modules are real.
const STUBBED_FROM_CHECKOUT = new Set([
  'expo-router',
  'react-native-safe-area-context',
  '@/context/AuthContext',
  '@/hooks/useColors',
  '@/hooks/useProductionMembershipPlans',
  '@/components/MembershipPaymentCollection',
  '@/lib/dormantClerkIntegration',
  '@/lib/mainBluebirdApiConfig',
  '@/lib/mainBluebirdApi',
]);

async function buildBundle() {
  const result = await esbuild.build({
    entryPoints: [resolve(here, 'membership-checkout-render/harness.tsx')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    jsx: 'automatic',
    resolveExtensions: ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js', '.jsx', '.mjs', '.json'],
    alias: {
      'react-native': 'react-native-web',
      'expo-secure-store': resolve(projectRoot, 'scripts/expo-secure-store.stub.mjs'),
      'expo-web-browser': resolve(projectRoot, 'scripts/expo-web-browser.stub.mjs'),
    },
    define: {
      'process.env.NODE_ENV': '"development"',
      __DEV__: 'true',
      global: 'window',
    },
    loader: { '.js': 'jsx' },
    logLevel: 'silent',
    plugins: [{
      name: 'checkout-boundary-stubs',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          if (args.importer === checkoutPath && STUBBED_FROM_CHECKOUT.has(args.path)) {
            return { path: stubsPath };
          }
          return undefined;
        });
      },
    }],
  });
  return result.outputFiles[0].text;
}

test('Base-to-Plus checkout renders without an update loop or repeated membership reads', { timeout: 120_000 }, async () => {
  const bundle = await buildBundle();
  const dir = mkdtempSync(join(tmpdir(), 'bb-checkout-render-'));
  // BLUEBIRD_CHROMIUM_PATH selects a locally installed Chromium when the
  // Playwright-managed browser for this version is not downloaded.
  const browser = await chromium.launch(
    process.env.BLUEBIRD_CHROMIUM_PATH ? { executablePath: process.env.BLUEBIRD_CHROMIUM_PATH } : {},
  );
  try {
    writeFileSync(join(dir, 'bundle.js'), bundle);
    writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body><div id="root"></div><script src="bundle.js"></script></body></html>');
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(String(error)));
    // payment-config and terms are not read on mount; any other request fails closed.
    await page.route('**/*', (route) => (route.request().url().startsWith('file:') ? route.continue() : route.abort()));
    await page.goto(`file://${join(dir, 'index.html')}`);

    await page.getByText('Move from Base to Plus').waitFor({ timeout: 15_000 });
    // Let any runaway effect show itself.
    await page.waitForTimeout(1500);
    const before = await page.evaluate(() => ({ ...window.__checkoutCalls }));
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => ({ ...window.__checkoutCalls }));

    assert.equal(errors.filter((text) => /Maximum update depth/i.test(text)).length, 0, errors.join('\n'));
    // The upgrade review renders while the mobile payment gate is closed.
    assert.equal(await page.getByText('Review price').count(), 1);
    assert.equal(await page.getByText('payment-phase:unavailable').count(), 1);
    // Upgrade renewal starts opted out.
    assert.equal(await page.getByText('Renew as Plus at the end of this term').count(), 1);
    assert.match(await page.locator('body').innerText(), /won’t renew automatically/);
    // Membership is read once on mount (plus the payment-state refresh), not per render.
    assert.ok(after.getMembership >= 1 && after.getMembership <= 3, `getMembership calls: ${after.getMembership}`);
    assert.ok(after.getMe <= 2, `getMe calls: ${after.getMe}`);
    assert.deepEqual(after, before, 'no further API reads once the screen settled');
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
