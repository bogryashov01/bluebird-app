// Behavioral test: member-only screens never mount for inactive accounts,
// and the never-subscribed / expired Membership layouts render the right content.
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
const stubsPath = resolve(here, 'member-gate-render/stubs.tsx');
const STUBBED = new Set([
  'expo-router', 'react-native-safe-area-context', '@/hooks/useColors', 'expo-linear-gradient',
  '@expo/vector-icons', '@/components/BluebirdLogo', '@/context/MembershipEntitlementContext',
]);

async function bundle() {
  const result = await esbuild.build({
    entryPoints: [resolve(here, 'member-gate-render/harness.tsx')],
    bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    resolveExtensions: ['.web.tsx', '.web.ts', '.tsx', '.ts', '.web.js', '.js', '.jsx', '.mjs', '.json'],
    alias: { 'react-native': 'react-native-web' },
    define: { 'process.env.NODE_ENV': '"development"', __DEV__: 'true', global: 'window' },
    loader: { '.js': 'jsx' },
    logLevel: 'silent',
    plugins: [{ name: 'stubs', setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => (STUBBED.has(args.path) ? { path: stubsPath } : undefined));
    } }],
  });
  return result.outputFiles[0].text;
}

test('member gate and non-member Membership layouts', { timeout: 120_000 }, async () => {
  const code = await bundle();
  const dir = mkdtempSync(join(tmpdir(), 'bb-member-gate-'));
  writeFileSync(join(dir, 'bundle.js'), code);
  const browser = await chromium.launch(process.env.BLUEBIRD_CHROMIUM_PATH ? { executablePath: process.env.BLUEBIRD_CHROMIUM_PATH } : {});
  const render = async (scenario, access = 'allowed') => {
    const html = `<!doctype html><html><body><div id="root"></div><script>window.__scenario=${JSON.stringify(scenario)};window.__access=${JSON.stringify(access)};</script><script src="bundle.js"></script></body></html>`;
    writeFileSync(join(dir, `${scenario.replace(':', '-')}-${access}.html`), html);
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    await page.goto(`file://${join(dir, `${scenario.replace(':', '-')}-${access}.html`)}`);
    await page.waitForTimeout(400);
    const text = await page.locator('body').innerText();
    const mounts = await page.evaluate(() => window.__protectedMounts);
    return { page, text, mounts, errors };
  };
  try {
    // Inactive, loading, and error never mount the protected screen.
    for (const access of ['membership_required', 'loading', 'error']) {
      const { text, mounts, errors } = await render('gate:connections', access);
      assert.deepEqual(errors, []);
      assert.equal(mounts, 0, `${access}: protected screen must not mount`);
      assert.doesNotMatch(text, /private conversation list/);
    }
    const locked = await render('gate:connections', 'membership_required');
    assert.match(locked.text, /Connect with Bluebird members/);
    assert.match(locked.text, /Become a Bluebird member to connect with fellow travelers/);
    await locked.page.getByText('View Membership Plans').click();
    assert.deepEqual(await locked.page.evaluate(() => window.__navigations), ['/(tabs)/membership']);
    assert.match((await render('gate:connections', 'error')).text, /couldn’t confirm your membership/);
    // Active members see the feature.
    const active = await render('gate:connections', 'allowed');
    assert.equal(active.mounts, 1);
    assert.match(active.text, /private conversation list/);

    // Never subscribed.
    const never = await render('join:never');
    for (const copy of ['Membership', 'Become a member', 'Your journey starts here',
      'Unlock exclusive flights and connect with fellow Bluebird members.', 'Choose your membership',
      'Base', '$3,995 / year', 'Plus', '$9,995 / year', 'Select Base', 'Select Plus']) {
      assert.ok(never.text.includes(copy), `never: ${copy}`);
    }
    for (const hidden of ['Membership expired', 'Skip the Line Passes', 'Referral Balance', 'SKIP THE LINE', 'REFERRAL']) {
      assert.equal(never.text.includes(hidden), false, `never hides ${hidden}`);
    }
    await never.page.getByText('Select Plus').click();
    assert.match((await never.page.evaluate(() => window.__navigations))[0], /"mode":"purchase","tier":"plus"/);

    // Expired and other inactive states.
    const expired = await render('join:expired');
    assert.ok(expired.text.includes('Membership expired'));
    assert.ok(expired.text.includes('Renew your membership'));
    assert.equal(expired.text.includes('Skip the Line Passes'), false);
    assert.equal(expired.text.includes('Referral Balance'), false);
    const inactive = await render('join:inactive');
    assert.ok(inactive.text.includes('Membership inactive'));
    assert.equal(inactive.text.includes('Membership expired'), false);
  } finally {
    await browser.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
