import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  MEMBERSHIP_REQUIRED_MESSAGE,
  VIEW_MEMBERSHIP_PLANS,
  classifyMembershipEntitlement,
  membershipConfirmedInactive,
  membershipGrantsMemberAccess,
} from '../scripts/.membership-entitlement.test.mjs';
import { adaptProductionMembershipForDashboard } from '../scripts/.membership-entitlement-dashboard.test.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

test('effective membership states come from GET /api/membership, not a stored tier', () => {
  const classify = (raw) => classifyMembershipEntitlement(adaptProductionMembershipForDashboard(raw));
  const base = { cancelAtPeriodEnd: false, recentEvents: [], currentPeriodEnd: '2027-01-15T00:00:00.000Z' };

  // 1. Never subscribed.
  const never = classify({ ...base, isMember: false, tier: null, status: null, paymentStatus: null, currentPeriodEnd: null });
  assert.deepEqual(never, { kind: 'non_member' });
  // 2. Expired Base whose stored status is still active (Production shape for the review account).
  const expired = classify({
    ...base, isMember: false, tier: 'base', status: 'expired', paymentStatus: 'none',
    currentPeriodStart: '2026-11-02T00:00:00.000Z', currentPeriodEnd: '2026-11-29T00:00:00.000Z',
    lastPaidAmountCents: 399500, lastDiscountPercent: 0, canceledAt: null, paymentMethod: null,
    scheduledTierChange: null, metaPurchase: null, startedAt: '2026-11-02T00:00:00.000Z',
  });
  assert.deepEqual(expired, { kind: 'inactive', reason: 'expired' });
  assert.equal(membershipGrantsMemberAccess(expired), false);
  // 3-4. Active Base and Plus.
  assert.deepEqual(classify({ ...base, isMember: true, tier: 'base', status: 'active', paymentStatus: 'succeeded' }), { kind: 'active', tier: 'base' });
  assert.deepEqual(classify({ ...base, isMember: true, tier: 'plus', status: 'active', paymentStatus: 'succeeded' }), { kind: 'active', tier: 'plus' });
  // 5. Auto-renew off keeps access until the server reports the period ended.
  const optOut = classify({ ...base, isMember: true, tier: 'plus', status: 'active', paymentStatus: 'succeeded', cancelAtPeriodEnd: true });
  assert.equal(membershipGrantsMemberAccess(optOut), true);
  // 6. Pending payment.
  const pending = classify({ ...base, isMember: false, tier: 'base', status: 'pending_payment', paymentStatus: 'pending' });
  assert.deepEqual(pending, { kind: 'pending_payment' });
  assert.equal(membershipGrantsMemberAccess(pending), false);
  // 7. API failure / unreadable response: no access, and not a new non-member.
  const failed = classifyMembershipEntitlement(null);
  assert.deepEqual(failed, { kind: 'error' });
  assert.equal(membershipGrantsMemberAccess(failed), false);
  assert.equal(membershipConfirmedInactive(failed), false);
  assert.equal(membershipConfirmedInactive({ kind: 'loading' }), false);
  // Canceled and lapsed former members are inactive, not "expired".
  assert.deepEqual(classify({ ...base, isMember: false, tier: 'plus', status: 'canceled' }), { kind: 'inactive', reason: 'canceled' });
  assert.deepEqual(classify({ ...base, isMember: false, tier: 'base', status: null }), { kind: 'inactive', reason: 'lapsed' });
  // A stored member flag with an ended status never grants access.
  assert.equal(membershipGrantsMemberAccess(classifyMembershipEntitlement({ isMember: true, tier: 'base', status: 'expired' })), false);
  assert.equal(MEMBERSHIP_REQUIRED_MESSAGE, 'An active Bluebird membership is required to access this feature.');
  assert.equal(VIEW_MEMBERSHIP_PLANS, 'View Membership Plans');
});

test('member-only routes, flight actions, settings, and realtime use the central entitlement', () => {
  for (const route of [
    'app/(tabs)/connections.tsx',
    'app/networking/connections.tsx',
    'app/networking/connections/[id].tsx',
    'app/networking/requests.tsx',
    'app/messages/[conversationId].tsx',
    'app/flight/join.tsx',
  ]) {
    const source = read(route);
    assert.match(source, /export default function \w+\(\) \{\s*return \(\s*<MemberFeatureGate/, route);
  }
  const connections = read('app/(tabs)/connections.tsx');
  assert.match(connections, /heading="Connect with Bluebird members"/);
  assert.match(connections, /Become a Bluebird member to connect with fellow travelers, start conversations, and make the most of your journey\./);
  const layout = read('app/_layout.tsx');
  assert.match(layout, /<MembershipEntitlementProvider>\s*<DemoJoinFlowProvider>\s*<RootLayoutNav \/>/);
  assert.match(read('components/MemberMessageRealtime.tsx'), /!memberAccess \|\|/);
  assert.match(read('app/flight/[id].tsx'), /memberAccess === 'membership_required' \? \(\s*<View testID="flight-queue-membership-required">/);
  assert.match(read('app/flight/queue-status.tsx'), /skipMemberAccess === 'allowed'/);
  assert.match(read('app/(tabs)/profile/index.tsx'), /isMemberConnectionsIntegrationEnabled\(\) && memberAccess === 'allowed'/);
  const tab = read('app/(tabs)/membership/index.tsx');
  assert.match(tab, /entitlement\?\.kind === 'non_member' \|\| entitlement\?\.kind === 'inactive'/);
  const provider = read('context/MembershipEntitlementContext.tsx');
  // No stale access: a failed refresh is an error, the configuration is stable, and refresh covers foreground, changes, and expiry.
  assert.match(provider, /setEntry\(\{ userId, state: \{ kind: 'error' \} \}\)/);
  assert.match(provider, /React\.useMemo\(\(\) => getMainBluebirdApiConfigurationOrNull\(\), \[\]\)/);
  assert.match(provider, /AppState\.addEventListener\('change'/);
  assert.match(provider, /subscribeDashboardMembershipChanged/);
  assert.match(provider, /setInterval\(/);
  // The account switch is keyed by Clerk user id.
  assert.match(provider, /entry\?\.userId === userId \? entry\.state : LOADING/);
});
