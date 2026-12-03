import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  classifyWindow,
  collapseList,
  stickyActionBarMaxHeight,
  welcomeTourHeroHeight,
  READABLE_CONTENT_MAX_WIDTH,
} from '../scripts/.responsive-layout.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// Sample windows (points) read from installed Xcode simulator profiles. The
// two foldable entries come from the "iPhone Duo" simulator profile's display
// list (pixels / scale 3); real-device behavior still needs visual checks.
const DEVICES = {
  'iPhone SE': { width: 375, height: 667 },
  'iPhone 13 mini': { width: 375, height: 812 },
  'iPhone 16': { width: 393, height: 852 },
  'iPhone 16 Pro Max': { width: 440, height: 956 },
  'iPhone Duo outer': { width: 466, height: 678 },
  'iPhone Duo inner': { width: 669, height: 951 },
};

test('size classes for supported iPhones', () => {
  const c = Object.fromEntries(Object.entries(DEVICES).map(([k, v]) => [k, classifyWindow(v)]));
  assert.equal(c['iPhone SE'].compactWidth, true);
  assert.equal(c['iPhone SE'].shortHeight, true);
  assert.equal(c['iPhone 13 mini'].compactWidth, true);
  assert.equal(c['iPhone 13 mini'].shortHeight, false);
  assert.equal(c['iPhone 16'].compactWidth, false);
  assert.equal(c['iPhone Duo outer'].shortHeight, true);
  assert.equal(c['iPhone Duo outer'].wide, false);
  assert.equal(c['iPhone Duo inner'].wide, true);
});

test('readable column only applies to the unfolded iPhone Duo', () => {
  for (const [name, size] of Object.entries(DEVICES)) {
    const { contentMaxWidth } = classifyWindow(size);
    if (name === 'iPhone Duo inner') assert.equal(contentMaxWidth, READABLE_CONTENT_MAX_WIDTH);
    else assert.equal(contentMaxWidth, undefined, name);
  }
  assert.ok(READABLE_CONTENT_MAX_WIDTH > DEVICES['iPhone 16 Pro Max'].width);
});

test('invalid sizes classify as neutral', () => {
  const c = classifyWindow({ width: Number.NaN, height: -1 });
  assert.deepEqual(
    [c.width, c.height, c.compactWidth, c.shortHeight, c.wide, c.contentMaxWidth],
    [0, 0, false, false, false, undefined],
  );
});

test('welcome tour hero leaves room for copy and the CTA on short screens', () => {
  assert.equal(welcomeTourHeroHeight(DEVICES['iPhone 16']), Math.round(852 * 0.55));
  assert.ok(welcomeTourHeroHeight(DEVICES['iPhone SE']) <= 667 * 0.42 + 1);
  assert.ok(welcomeTourHeroHeight(DEVICES['iPhone Duo outer']) < 300);
});

test('no module-scope window measurement remains in components', () => {
  assert.doesNotMatch(read('components/PassCelebration.tsx'), /Dimensions\.get\(/);
});

test('brand-navy auth surfaces keep light status bar content in both themes', () => {
  for (const file of [
    'app/(auth)/welcome.tsx',
    'app/(auth)/phone.tsx',
    'app/(auth)/verify-code.tsx',
    'app/(auth)/complete-registration.tsx',
    'app/(auth)/onboarding.tsx',
    'app/(auth)/splash.tsx',
    'components/ClerkAuthPanel.tsx',
    'components/ClerkSignedInScreen.tsx',
    'components/ClerkAccountLoading.tsx',
    'components/ClerkStartupStateView.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /<StatusBar style="light" \/>/, file);
    assert.doesNotMatch(source, /StatusBar style=\{colors\.scheme === 'dark' \? 'light' : 'dark'\}/, file);
  }
});

test('text-bearing auth controls grow with Dynamic Type instead of clipping', () => {
  for (const file of ['app/(auth)/phone.tsx', 'app/(auth)/complete-registration.tsx']) {
    const source = read(file);
    assert.doesNotMatch(source, /submitBtn: \{ height: 56/, file);
    assert.match(source, /submitBtn: \{ minHeight: 56/, file);
  }
});

test('bottom sheets with text inputs avoid the keyboard', () => {
  for (const file of [
    'components/AccountDeletionPhoneReverificationModal.tsx',
    'app/account/passengers.tsx',
  ]) {
    assert.match(read(file), /<KeyboardAvoidingView/, file);
  }
});

test('Flight Details action bar is capped relative to the window, never below 160pt', () => {
  assert.equal(stickyActionBarMaxHeight(DEVICES['iPhone SE']), Math.round(667 * 0.45));
  assert.equal(stickyActionBarMaxHeight(DEVICES['iPhone 16']), Math.round(852 * 0.4));
  assert.equal(stickyActionBarMaxHeight({ width: 375, height: 300 }), 160);
  assert.equal(stickyActionBarMaxHeight({ width: 0, height: 0 }), 320);
  const source = read('app/flight/[id].tsx');
  assert.match(source, /testID="flight-detail-cta-scroll"/);
  assert.match(source, /maxHeight: ctaBarMaxHeight/);
  assert.doesNotMatch(source, /paddingBottom: botPad \+ 128/);
});

test('collapsed lists keep the current member visible and report hidden rows', () => {
  const items = Array.from({ length: 9 }, (_, i) => ({ position: i + 1 }));
  const collapsed = collapseList(items, { limit: 5, expanded: false, keep: (m) => m.position === 8 });
  assert.deepEqual(collapsed.visible.map((m) => m.position), [1, 2, 3, 4, 5, 8]);
  assert.equal(collapsed.hiddenCount, 3);
  assert.equal(collapseList(items, { limit: 5, expanded: true }).visible.length, 9);
  assert.equal(collapseList(items.slice(0, 4), { limit: 5, expanded: false }).hiddenCount, 0);
});

test('queue and incoming-request lists no longer use fixed-height boxes', () => {
  const status = read('app/queue/status.tsx');
  assert.doesNotMatch(status, /memberList: \{ maxHeight: 280/);
  assert.match(status, /testID="queue-members-toggle"/);
  const connections = read('components/MemberConnectionsScreen.tsx');
  assert.doesNotMatch(connections, /dialogScroll: \{ maxHeight: 320 \}/);
  assert.match(connections, /dialogScroll: \{ flexGrow: 0, flexShrink: 1 \}/);
});

test('celebration overlays and the demo banner keep light status bar content', () => {
  for (const file of ['components/PassCelebration.tsx', 'components/ApplyingPassOverlay.tsx']) {
    assert.match(read(file), /<StatusBar style="light" \/>/, file);
  }
  assert.match(read('app/_layout.tsx'), /brand-navy demo banner in both themes. \*\/\}\n\s+<StatusBar style="light" \/>/);
});

test('tab headers share the readable content column', () => {
  assert.equal((read('app/(tabs)/trips/index.tsx').match(/styles\.header, readableColumn/g) ?? []).length, 4);
  assert.equal((read('components/ClerkTrips.tsx').match(/styles\.header, readableColumn/g) ?? []).length, 3);
  assert.match(read('components/MemberConnectionsScreen.tsx'), /styles\.header, readableColumn/);
});

test('Welcome legal links open only the verified Terms and Privacy destinations', () => {
  const source = read('app/(auth)/welcome.tsx');
  assert.match(source, /openVerifiedSupportResource\(verifiedSupportResource\(id\)/);
  assert.match(source, /onPress=\{\(\) => \{ void openLegal\('terms'\); \}\}/);
  assert.match(source, /onPress=\{\(\) => \{ void openLegal\('privacy'\); \}\}/);
  assert.equal((source.match(/accessibilityRole="link"/g) ?? []).length, 2);
  assert.doesNotMatch(source, /https?:\/\//);
});

test('accessibility font scaling is not restricted', () => {
  for (const file of ['app/(auth)/welcome.tsx', 'app/flight/[id].tsx', 'app/queue/status.tsx', 'components/MemberConnectionsScreen.tsx']) {
    assert.doesNotMatch(read(file), /allowFontScaling=\{false\}|maxFontSizeMultiplier/, file);
  }
});
