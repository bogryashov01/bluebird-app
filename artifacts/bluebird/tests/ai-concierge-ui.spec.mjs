import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  AI_CONCIERGE_COMPOSER_WARN_REMAINING,
  CONCIERGE_LIST_BOTTOM_SPACING,
  classifyConciergeListChange,
  conciergeBottomOffset,
  conciergeEntryVisible,
  conciergeReplyScrollTarget,
  conciergeFailureAction,
  conciergeShowsAvailability,
  conciergeSupportUrlFor,
  isNearBottom,
  presentConciergeAccess,
  presentConciergeComposer,
} from '../scripts/.ai-concierge-ui.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const base = { authMode: 'clerk', demoMode: false, integrationEnabled: true, sessionLoaded: true, signedIn: true, memberAccess: 'allowed' };

test('access: demo and legacy unchanged; production gated by flag, session and active membership', () => {
  assert.equal(presentConciergeAccess({ ...base, demoMode: true, integrationEnabled: false }), 'demo');
  assert.equal(presentConciergeAccess({ ...base, authMode: 'local' }), 'legacy');
  assert.equal(presentConciergeAccess({ ...base, integrationEnabled: false }), 'disabled');
  assert.equal(presentConciergeAccess({ ...base, sessionLoaded: false, signedIn: false }), 'loading');
  assert.equal(presentConciergeAccess({ ...base, signedIn: false }), 'signed-out');
  assert.equal(presentConciergeAccess({ ...base, memberAccess: 'loading' }), 'loading');
  assert.equal(presentConciergeAccess({ ...base, memberAccess: 'membership_required' }), 'membership_required');
  assert.equal(presentConciergeAccess({ ...base, memberAccess: 'error' }), 'membership_error');
  assert.equal(presentConciergeAccess(base), 'chat');
  // Flag off wins over membership: never a live chat.
  assert.equal(presentConciergeAccess({ ...base, integrationEnabled: false, memberAccess: 'allowed' }), 'disabled');
});

test('entry points appear only where the Concierge is usable', () => {
  assert.equal(conciergeEntryVisible({ demoMode: true, integrationEnabled: false, memberAccess: 'loading' }), true);
  assert.equal(conciergeEntryVisible({ demoMode: false, integrationEnabled: true, memberAccess: 'allowed' }), true);
  for (const memberAccess of ['loading', 'membership_required', 'error']) {
    assert.equal(conciergeEntryVisible({ demoMode: false, integrationEnabled: true, memberAccess }), false, memberAccess);
  }
  assert.equal(conciergeEntryVisible({ demoMode: false, integrationEnabled: false, memberAccess: 'allowed' }), false);
});

test('header availability subtitle only for a usable chat', () => {
  for (const access of ['chat', 'demo', 'legacy']) assert.equal(conciergeShowsAvailability(access), true, access);
  for (const access of ['disabled', 'signed-out', 'loading', 'membership_required', 'membership_error']) {
    assert.equal(conciergeShowsAvailability(access), false, access);
  }
});

test('composer: 4,000-character limit, counter near the limit, one submission at a time', () => {
  assert.deepEqual(
    presentConciergeComposer({ draft: 'Hello', sending: false }),
    { length: 5, remaining: 3995, counter: null, overLimit: false, canSend: true },
  );
  // Typing while a reply is pending is allowed; submitting is not.
  assert.equal(presentConciergeComposer({ draft: 'Next question', sending: true }).canSend, false);
  assert.equal(presentConciergeComposer({ draft: '   \n ', sending: false }).canSend, false);
  const near = presentConciergeComposer({ draft: 'a'.repeat(4000 - AI_CONCIERGE_COMPOSER_WARN_REMAINING), sending: false });
  assert.equal(near.counter, '3,800 / 4,000');
  const full = presentConciergeComposer({ draft: 'a'.repeat(4000), sending: false });
  assert.equal(full.canSend, true);
  assert.equal(full.remaining, 0);
  const over = presentConciergeComposer({ draft: 'a'.repeat(4001), sending: false });
  assert.equal(over.overLimit, true);
  assert.equal(over.canSend, false);
  // Counted in characters, not UTF-16 units.
  assert.equal(presentConciergeComposer({ draft: '✈️🛩', sending: false }).length, 3);
});

test('scrolling: list changes are classified so only new content at the end scrolls', () => {
  const base = { previousFirstKey: 'server-1', previousLastKey: 'server-9', firstKey: 'server-1', lastIsNewAssistantReply: false };
  assert.equal(classifyConciergeListChange({ ...base, previousFirstKey: null, previousLastKey: null, lastKey: 'server-9' }), 'initial');
  // A sent question (optimistic row) is an append: scroll to it.
  assert.equal(classifyConciergeListChange({ ...base, lastKey: 'pending-user-local-a' }), 'append');
  // The reply replaces the optimistic row and lands last.
  assert.equal(classifyConciergeListChange({ ...base, previousLastKey: 'pending-user-local-a', lastKey: 'server-11', lastIsNewAssistantReply: true }), 'reply');
  // Older history is prepended: never scroll.
  assert.equal(classifyConciergeListChange({ ...base, firstKey: 'server-0', lastKey: 'server-9' }), 'prepend');
  assert.equal(classifyConciergeListChange({ ...base, lastKey: 'server-9' }), 'none');
  assert.equal(classifyConciergeListChange({ ...base, lastKey: null }), 'none');
  assert.equal(isNearBottom({ contentHeight: 2000, layoutHeight: 600, offsetY: 1300 }), true);
  assert.equal(isNearBottom({ contentHeight: 2000, layoutHeight: 600, offsetY: 900 }), false);
});

test('scrolling: a short reply follows to the end; a long reply opens at its question', () => {
  // Question at y=1500, short reply ending at 1700; viewport 600, content 1800.
  assert.deepEqual(conciergeReplyScrollTarget({ questionY: 1500, replyBottom: 1700, contentHeight: 1800, viewportHeight: 600 }), { kind: 'end' });
  // Long reply: question at 1500, reply ends at 2900; content 3000.
  assert.deepEqual(conciergeReplyScrollTarget({ questionY: 1500, replyBottom: 2900, contentHeight: 3000, viewportHeight: 600 }), { kind: 'offset', offset: 1492 });
  // Content height not yet updated: the reply's own frame still bounds it.
  assert.deepEqual(conciergeReplyScrollTarget({ questionY: 1500, replyBottom: 2900, contentHeight: 1800, viewportHeight: 600 }), { kind: 'offset', offset: 1492 });
  // Never a negative offset.
  assert.deepEqual(conciergeReplyScrollTarget({ questionY: 0, replyBottom: 2000, contentHeight: 2100, viewportHeight: 600 }), { kind: 'offset', offset: 0 });
});

test('scrolling to the bottom uses the measured content height, so the chips are fully visible', () => {
  // Content 2000 (rows + gaps + typing indicator + chips + bottom padding), viewport 600.
  assert.equal(conciergeBottomOffset({ contentHeight: 2000, viewportHeight: 600 }), 1400);
  // Short conversation: never a negative offset.
  assert.equal(conciergeBottomOffset({ contentHeight: 300, viewportHeight: 600 }), 0);
  assert.ok(CONCIERGE_LIST_BOTTOM_SPACING >= 8 && CONCIERGE_LIST_BOTTOM_SPACING <= 12);
  const chat = read('components/ProductionAiConciergeChat.tsx');
  assert.match(chat, /offset: conciergeBottomOffset\(\{ contentHeight, viewportHeight \}\)/);
  // scrollToEnd is only a fallback before the first measurement.
  assert.equal((chat.match(/scrollToEnd\(/g) ?? []).length, 1);
  assert.match(chat, /if \(contentHeight <= 0 \|\| viewportHeight <= 0\) \{\s*flatListRef\.current\?\.scrollToEnd/);
  assert.match(chat, /messageList: \{ padding: 16, paddingBottom: CONCIERGE_LIST_BOTTOM_SPACING,/);
  // The composer owns the keyboard and safe-area insets; the list does not add them again.
  assert.doesNotMatch(chat, /messageList: \{[^}]*insets/);
});

test('scroll wiring: one layout-driven controller, no timers, user drags stop following', () => {
  const chat = read('components/ProductionAiConciergeChat.tsx');
  assert.doesNotMatch(chat, /setTimeout|requestAnimationFrame|InteractionManager/);
  assert.doesNotMatch(chat, /shouldAutoScrollConcierge|pendingScrollRef|userJustSentRef/);
  // Intent is recorded before native layout events, not in a passive effect.
  assert.match(chat, /useLayoutEffect\(\(\) => \{\s*const previous = previousKeysRef\.current;/);
  assert.match(chat, /setInput\(''\);\s*followNewMessage\(\);\s*void concierge\.send\(text\);/);
  assert.match(chat, /onPress=\{\(\) => \{ followNewMessage\(\); void concierge\.retryFailed\(item\.localId\); \}\}/);
  // Every content size change while following stays pinned (question, typing indicator, reply).
  assert.match(chat, /if \(!followRef\.current \|\| concierge\.messages\.length === 0\) return;\s*scrollToLatest\(/);
  // Prepends keep position.
  assert.match(chat, /if \(change === 'prepend'\) \{\s*skipNextContentScrollRef\.current = true;/);
  // Programmatic scrolling never changes "following".
  assert.match(chat, /if \(userScrollingRef\.current\) updateFollowFromScroll\(event\);/);
  assert.match(chat, /onScrollBeginDrag=\{onScrollBeginDrag\}/);
  // Keyboard and composer height changes resize the viewport.
  assert.match(chat, /onLayout=\{onListLayout\}/);
  assert.match(chat, /CellRendererComponent=\{MessageCell\}/);
});

test('reply rendering: Markdown for assistant replies, flight links open natively, member text as typed', () => {
  const chat = read('components/ProductionAiConciergeChat.tsx');
  assert.match(chat, /const blocks = mine \? null : markdownFor\(item\.message\);/);
  assert.match(chat, /<ConciergeMarkdownBody blocks=\{blocks\} colors=\{colors\} onOpenLink=\{openReplyLink\} \/>/);
  assert.match(chat, /router\.push\(\{ pathname: '\/flight\/\[id\]', params: \{ id: span\.flightId \} \}\);/);
  assert.match(chat, /void concierge\.openLink\(span\.url\);/);
  assert.match(chat, /accessibilityRole="link"/);
  // Theme colors only (light and dark).
  assert.match(chat, /styles\.mdLink, \{ color: colors\.primary \}/);
});

test('support link: server URL on fresh replies, verified contact page for history, never on other messages', () => {
  const fallback = 'https://bluebirdjets.com/contact';
  assert.equal(conciergeSupportUrlFor({ role: 'assistant', status: 'needs_support', sendSupportUrl: 'https://bluebirdjets.com/support', verifiedFallbackUrl: fallback }), 'https://bluebirdjets.com/support');
  assert.equal(conciergeSupportUrlFor({ role: 'assistant', status: 'needs_support', sendSupportUrl: null, verifiedFallbackUrl: fallback }), fallback);
  assert.equal(conciergeSupportUrlFor({ role: 'assistant', status: 'answered', sendSupportUrl: null, verifiedFallbackUrl: fallback }), null);
  assert.equal(conciergeSupportUrlFor({ role: 'user', status: 'needs_support', sendSupportUrl: null, verifiedFallbackUrl: fallback }), null);
  assert.match(read('lib/supportResources.ts'), /id: 'contact-page',[\s\S]*?url: 'https:\/\/bluebirdjets\.com\/contact'/);
});

test('failure actions: membership opens plans, auth signs in, others retry', () => {
  assert.equal(conciergeFailureAction('membership_required'), 'membership');
  assert.equal(conciergeFailureAction('unauthorized'), 'sign-in');
  assert.equal(conciergeFailureAction('token'), 'sign-in');
  assert.equal(conciergeFailureAction('network'), 'retry');
  assert.equal(conciergeFailureAction('timeout'), 'retry');
  assert.equal(conciergeFailureAction('configuration'), 'none');
  assert.equal(conciergeFailureAction('cancelled'), 'none');
  assert.equal(conciergeFailureAction(null), 'none');
});

test('screen wiring: membership gate, signed-out state, plans action', () => {
  const screen = read('app/concierge.tsx');
  assert.match(screen, /case 'signed-out':[\s\S]*?testID="concierge-signed-out"/);
  assert.match(screen, /<MemberFeatureGate[\s\S]*?belowHeader[\s\S]*?<ProductionAiConciergeChat \/>\s*<\/MemberFeatureGate>/);
  const gate = read('components/MembershipRequiredScreen.tsx');
  assert.match(gate, /testID=\{`\$\{testID\}-view-plans`\}/);
  assert.match(gate, /const topInset = belowHeader \? 0 :/);
  const chat = read('components/ProductionAiConciergeChat.tsx');
  assert.match(chat, /if \(concierge\.failure === 'membership_required'\) refreshEntitlement\(\);/);
  assert.match(chat, /onPress=\{openMembershipPlans\}/);
});

test('entry points: no "Not available yet", gated by the shared access hook', () => {
  const profile = read('app/(tabs)/profile/index.tsx');
  assert.doesNotMatch(profile, /Not available yet/);
  assert.match(profile, /\.\.\.\(conciergeEntryVisible \? \[\{\s*label: 'AI Concierge',/);
  assert.match(read('app/(tabs)/discover/index.tsx'), /showConcierge=\{conciergeEntryVisible\}/);
});

test('header: grows with text, 44pt back target, safe area, readable column', () => {
  const header = read('components/ConciergeHeader.tsx');
  assert.match(header, /row: \{\s*minHeight: 60,/);
  assert.doesNotMatch(header, /row: \{\s*height: 60/);
  assert.match(header, /backBtn: \{\s*width: 44,\s*height: 44,/);
  assert.match(header, /paddingTop: topPad,/);
  assert.match(header, /styles\.row, readableColumn/);
  assert.match(header, /\{available \? \(/);
  assert.doesNotMatch(header, /numberOfLines=\{1\}/);
});

test('chat: keyboard, composer, scrolling, accessibility, responsive width, AI text untouched', () => {
  const chat = read('components/ProductionAiConciergeChat.tsx');
  assert.match(chat, /automaticOffset/);
  assert.doesNotMatch(chat, /keyboardVerticalOffset=\{[^}]*insets\.top \+ 60/);
  assert.match(chat, /keyboardVisible \? 0 : insets\.bottom/);
  assert.match(chat, /multiline\s/);
  assert.match(chat, /maxLength=\{AI_CONCIERGE_MAX_BODY_LENGTH\}/);
  assert.match(chat, /editable\s/);
  assert.doesNotMatch(chat, /editable=\{!concierge\.sending\}/);
  assert.match(chat, /disabled=\{!composer\.canSend\}/);
  assert.match(chat, /maintainVisibleContentPosition=\{\{ minIndexForVisible: 0 \}\}/);
  assert.doesNotMatch(chat, /onContentSizeChange=\{\(\) => flatListRef\.current\?\.scrollToEnd/);
  assert.match(chat, /accessibilityLabel=\{concierge\.sending \? 'Sending message' : 'Send message'\}/);
  assert.match(chat, /accessibilityLabel="AI Concierge is replying"/);
  assert.match(chat, /announceForAccessibility\('New reply from AI Concierge\.'\)/);
  assert.match(chat, /accessibilityLabel=\{`Ask about \$\{topic\.label\}`\}/);
  assert.equal((chat.match(/readableColumn/g) ?? []).length >= 4, true);
  // AI replies render exactly as received.
  assert.match(chat, /\{item\.message\.body\}/);
  assert.doesNotMatch(chat, /presentAircraft|presentMemberName|body\.replace\(|message\.body\.\w+\(/);
  assert.doesNotMatch(chat, /AsyncStorage|SecureStore/);
});

test('only the live internal TestFlight profile enables the Concierge', () => {
  const eas = JSON.parse(read('eas.json'));
  for (const [name, profile] of Object.entries(eas.build ?? {})) {
    const flag = (profile.env ?? {}).EXPO_PUBLIC_BLUEBIRD_AI_CONCIERGE;
    if (name === 'production-live-internal') assert.equal(flag, 'true', name);
    else assert.equal(flag, undefined, name);
  }
});
