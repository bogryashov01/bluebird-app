import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  formatMemberFullName,
  formatMemberInitials,
  isAcceptedConnection,
  presentMemberName,
  MEMBER_NAME_FALLBACK,
} from '../scripts/.member-name-privacy.test.mjs';
import { presentLeaderPreviewTitle, presentQueueRowName } from '../scripts/.member-name-privacy-queue.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const sarah = { firstName: 'Sarah', lastName: 'Johnson' };

test('initials are formatted as "S. J." from names, display names, or server initials', () => {
  assert.equal(formatMemberInitials(sarah), 'S. J.');
  assert.equal(formatMemberInitials({ firstName: '  sarah ', lastName: ' johnson ' }), 'S. J.');
  assert.equal(formatMemberInitials({ displayName: 'Sarah  Ann Johnson' }), 'S. J.');
  assert.equal(formatMemberInitials({ initials: 'sj' }), 'S. J.');
  assert.equal(formatMemberInitials({ firstName: 'Sarah', lastName: null }), 'S.');
  assert.equal(formatMemberInitials({ firstName: null, lastName: "O'Neil" }), 'O.');
  assert.equal(formatMemberInitials({ firstName: 'élodie', lastName: 'Zoë' }), 'É. Z.');
  assert.equal(formatMemberInitials({ firstName: '', lastName: '  ' }), null);
  assert.equal(formatMemberInitials({}), null);
});

test('full name only for an accepted connection', () => {
  assert.equal(presentMemberName(sarah, { connectionAccepted: true }), 'Sarah Johnson');
  assert.equal(presentMemberName(sarah, { connectionAccepted: false }), 'S. J.');
  assert.equal(presentMemberName({ firstName: null, lastName: null }, { connectionAccepted: true }), MEMBER_NAME_FALLBACK);
  assert.equal(presentMemberName({}, { connectionAccepted: false, fallback: 'Unavailable member' }), 'Unavailable member');
  assert.equal(formatMemberFullName({ displayName: ' Sarah Johnson ' }), 'Sarah Johnson');
});

test('only accepted relationships reveal names; pending, declined, removed and blocked do not', () => {
  assert.equal(isAcceptedConnection('accepted'), true);
  assert.equal(isAcceptedConnection('connected'), true);
  for (const status of ['pending', 'declined', 'removed', 'blocked', 'outgoing', 'incoming', 'none', null, undefined]) {
    assert.equal(isAcceptedConnection(status), false, String(status));
    assert.equal(
      presentMemberName(sarah, { connectionAccepted: isAcceptedConnection(status) }),
      'S. J.',
      String(status),
    );
  }
});

test('Flight Details queue leader: initials until queue-status reports accepted', () => {
  const leader = { displayName: 'Sarah Johnson', firstName: 'Sarah', lastName: 'Johnson', initials: 'SJ' };
  assert.equal(presentLeaderPreviewTitle(leader), 'S. J.');
  assert.equal(presentLeaderPreviewTitle({ ...leader, connectionAccepted: false }), 'S. J.');
  assert.equal(presentLeaderPreviewTitle({ ...leader, connectionAccepted: true }), 'Sarah Johnson');
  assert.deepEqual(
    presentQueueRowName({ initials: 'SJ', displayName: 'Sarah Johnson', connectionAccepted: false }),
    { name: 'S. J.', revealed: false },
  );
  assert.deepEqual(
    presentQueueRowName({ initials: 'SJ', displayName: 'Sarah Johnson', connectionAccepted: true }),
    { name: 'Sarah Johnson', revealed: true },
  );
  assert.deepEqual(
    presentQueueRowName({ initials: 'SJ', displayName: 'user_123', connectionAccepted: true }),
    { name: 'S. J.', revealed: false },
  );

  const screen = read('app/flight/[id].tsx');
  assert.match(screen, /connectionAccepted=\{member\.isViewer \|\| \(first && leaderConnection\.kind === 'accepted'\)\}/);
  assert.match(screen, /connectionAccepted: frontPreview === 'production' && leaderConnection\.kind === 'accepted'/);
  assert.match(screen, /presentQueueRowName\(\{ initials, displayName, connectionAccepted \}\)/);
});

test('Connections: requests, search and the profile sheet use the authoritative status', () => {
  const screen = read('components/MemberConnectionsScreen.tsx');
  assert.match(screen, /presentMemberName\(request\.recipient, \{ connectionAccepted: isAcceptedConnection\(request\.status\) \}\)/);
  assert.match(screen, /presentMemberName\(request\.requester, \{ connectionAccepted: isAcceptedConnection\(request\.status\) \}\)/);
  assert.match(screen, /presentMemberName\(incoming\.requester, \{ connectionAccepted: isAcceptedConnection\(incoming\.status\) \}\)/);
  assert.match(screen, /presentMemberName\(foundMember, \{ connectionAccepted: discoveredState === 'connected' \}\)/);
  assert.match(screen, /presentMemberName\(discovery, \{ connectionAccepted: discoveredState === 'connected' \}\)/);
  assert.doesNotMatch(screen, /connectionMemberLabel\((foundMember|discovery|request\.requester|incoming\.requester)\)/);
  assert.doesNotMatch(screen, /outgoingRecipientLabel\(/);
  // Accepted connections keep the full name.
  assert.match(screen, /connectionMemberLabel\(accepted\.member\)/);
  assert.match(screen, /const label = connectionMemberLabel\(connection\.member\);/);

  const hook = read('lib/useMemberConnections.ts');
  assert.match(hook, /Request sent to \$\{presentMemberName\(result\.data\.connection\.recipient, \{ connectionAccepted: false \}\)\}/);
});

test('demo connections preview, legacy requests and blocked members follow the same rule', () => {
  const hub = read('components/ConnectionsPreviewHub.tsx');
  assert.match(hub, /connectionAccepted: member\.relationship === 'connected'/);
  assert.match(hub, /connectionAccepted: conversation\.closedReason === null/);
  assert.equal((hub.match(/presentMemberName\(request\.member, \{ connectionAccepted: false \}\)/g) ?? []).length, 2);
  assert.doesNotMatch(hub, /\{(member|request\.member|conversation\.member)\.displayName\}/);
  assert.match(read('components/ConnectionsPreviewMember.tsx'), /connectionAccepted: card\?\.relationship === 'connected'/);
  assert.match(read('components/ConnectionsPreviewChat.tsx'), /connectionAccepted: conversation\.closedReason === null/);
  assert.match(read('app/networking/requests.tsx'), /connectionAccepted: false, fallback: 'A member'/);
  assert.match(read('lib/memberSafety.ts'), /presentMemberName\(member, \{ connectionAccepted: false, fallback: 'Unavailable member' \}\)/);
});
