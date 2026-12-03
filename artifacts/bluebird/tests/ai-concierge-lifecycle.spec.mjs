import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createAiConciergeClient,
  createAiConciergeClientMessageId,
} from '../scripts/.ai-concierge-lifecycle-client.test.mjs';
import {
  AI_CONCIERGE_UNCONFIRMED_COPY,
  addPendingConciergeMessage,
  applyConciergeHistory,
  applyConciergeSendSuccess,
  conciergeServerMessages,
  isConciergeKeyTakenByOtherMessage,
  isConciergeMessagePersisted,
  markConciergeSendFailed,
} from '../scripts/.ai-concierge-lifecycle-state.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CONVERSATION_ID = '22222222-2222-4222-8222-222222222222';

/**
 * Fake of the real Production contract (sanitized, observed 2026-12-03):
 * UUID conversationId, user status null, the user's clientMessageId echoed on
 * the assistant reply, conversation + hasMore on history, replayed: true for a
 * repeated key with the same body, and 409 for a repeated key with a new body.
 */
function productionServer() {
  const messages = [];
  const byKey = new Map();
  const failures = [];
  let nextId = 40;
  let clock = Date.parse('2026-12-03T16:30:00.000Z');
  const stamp = () => new Date((clock += 1000)).toISOString();
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
  return {
    messages,
    sent: [],
    failNext(response) { failures.push(response); },
    historyPage: () => ({
      conversation: { id: CONVERSATION_ID, createdAt: '2026-12-03T16:00:00.000Z', updatedAt: stamp() },
      messages: messages.map((message) => ({ ...message })),
      nextBefore: null,
      hasMore: false,
    }),
    async fetcher(url, init) {
      if (failures.length) {
        const failure = failures.shift();
        if (failure === 'network') throw new TypeError('Network request failed');
        return json(failure.body, failure.status);
      }
      if (init.method === 'GET') return json(this.historyPage());
      const { clientMessageId, body } = JSON.parse(init.body);
      this.sent.push(clientMessageId);
      const existing = byKey.get(clientMessageId);
      if (existing) {
        if (existing.userMessage.body !== body) return json({ error: 'Conflict.', code: 'client_message_conflict' }, 409);
        return json({ conversationId: CONVERSATION_ID, ...existing, replayed: true, supportUrl: null });
      }
      const user = { id: (nextId += 1), conversationId: CONVERSATION_ID, clientMessageId, role: 'user', body, status: null, createdAt: stamp() };
      const assistant = { id: (nextId += 1), conversationId: CONVERSATION_ID, clientMessageId, role: 'assistant', body: `Reply to: ${body}`, status: 'answered', createdAt: stamp() };
      messages.push(user, assistant);
      byKey.set(clientMessageId, { userMessage: user, assistantMessage: assistant });
      return json({ conversationId: CONVERSATION_ID, userMessage: user, assistantMessage: assistant, replayed: false, supportUrl: null });
    },
  };
}

function clientFor(server) {
  return createAiConciergeClient({
    enabled: true,
    nativeAuthTest: false,
    environment: 'production',
    baseUrl: 'https://bluebirdjets.com/api',
    getAccessToken: async () => 'clerk-session-jwt',
    fetcher: (url, init) => server.fetcher(url, init),
  });
}

/** Mirrors useAiConcierge.send: optimistic item, then reconcile or fail. */
async function send(client, state, body, existing) {
  const clientMessageId = existing?.clientMessageId ?? createAiConciergeClientMessageId(() => '');
  const localId = existing?.localId ?? `local-${clientMessageId}`;
  state.items = addPendingConciergeMessage(state.items, { localId, clientMessageId, body, createdAt: '2026-12-03T16:29:00.000Z' });
  state.visibleWhilePending = view(state.items);
  const result = await client.send({ clientMessageId, body });
  if (result.kind === 'loaded') {
    state.items = applyConciergeSendSuccess(state.items, { localId, ...result.data });
    state.banner = null;
    return { ok: true, clientMessageId, localId, result };
  }
  if (result.code === 'conflict') {
    state.banner = 'conflict';
    const page = await client.history();
    if (page.kind === 'loaded') state.items = applyConciergeHistory(state.items, page.data.messages);
    if (page.kind === 'loaded' && isConciergeMessagePersisted(page.data.messages, clientMessageId, body)) {
      state.items = state.items.filter((item) => item.kind === 'server' || item.localId !== localId);
      state.banner = null;
      return { ok: true, clientMessageId, localId, result };
    }
    const taken = page.kind === 'loaded' && isConciergeKeyTakenByOtherMessage(page.data.messages, clientMessageId, body);
    state.items = markConciergeSendFailed(state.items, {
      localId,
      error: AI_CONCIERGE_UNCONFIRMED_COPY,
      ...(taken ? { replacementClientMessageId: createAiConciergeClientMessageId(() => '') } : {}),
    });
    return { ok: false, clientMessageId, localId, result };
  }
  state.items = markConciergeSendFailed(state.items, { localId, error: 'failed' });
  state.banner = result.code;
  return { ok: false, clientMessageId, localId, result };
}

const view = (items) => items.map((item) => (item.kind === 'server'
  ? `${item.message.role}:${item.message.body}`
  : `${item.kind}:${item.body}`));

test('every new message gets a fresh clientMessageId, even without crypto.randomUUID (Hermes)', () => {
  const ids = new Set();
  for (let index = 0; index < 2000; index += 1) {
    const id = createAiConciergeClientMessageId(() => '');
    assert.match(id, UUID_V4);
    ids.add(id);
  }
  assert.equal(ids.size, 2000);
  // The old fallback produced this same key for every message.
  assert.equal(ids.has('00000000-0000-4000-8000-000000000000'), false);
  assert.notEqual(createAiConciergeClientMessageId(() => { throw new Error('unavailable'); }), createAiConciergeClientMessageId(() => 'not-a-uuid'));
  const native = '6F1C2E3A-4B5D-4E6F-8A9B-0C1D2E3F4A5B';
  assert.equal(createAiConciergeClientMessageId(() => native), native.toLowerCase());
  // The app supplies expo-crypto's native generator.
  const hook = read('lib/useAiConcierge.ts');
  assert.match(hook, /import \* as Crypto from 'expo-crypto';/);
  assert.match(hook, /createAiConciergeClientMessageId\(\(\) => Crypto\.randomUUID\(\)\)/);
  assert.match(hook, /existing\?\.clientMessageId \?\? newClientMessageId\(\)/);
});

test('two consecutive different questions: optimistic, then each reply appears without another send', async () => {
  const server = productionServer();
  const client = clientFor(server);
  const state = { items: [], banner: null };

  const first = await send(client, state, 'What is the baggage policy?');
  assert.deepEqual(state.visibleWhilePending, ['pending-user:What is the baggage policy?']);
  assert.equal(first.ok, true);
  assert.deepEqual(view(state.items), [
    'user:What is the baggage policy?',
    'assistant:Reply to: What is the baggage policy?',
  ]);

  const second = await send(client, state, 'Can I bring a pet?');
  assert.deepEqual(state.visibleWhilePending.slice(-1), ['pending-user:Can I bring a pet?']);
  assert.equal(second.ok, true);
  assert.notEqual(second.clientMessageId, first.clientMessageId);
  assert.equal(second.result.data.replayed, false);
  assert.deepEqual(view(state.items), [
    'user:What is the baggage policy?',
    'assistant:Reply to: What is the baggage policy?',
    'user:Can I bring a pet?',
    'assistant:Reply to: Can I bring a pet?',
  ]);
  assert.equal(state.banner, null);
  assert.deepEqual(server.sent, [first.clientMessageId, second.clientMessageId]);
});

test('the old shared-key bug: a reused key replays or conflicts, and the new question is never discarded', async () => {
  const server = productionServer();
  const client = clientFor(server);
  const state = { items: [], banner: null };
  const reused = '00000000-0000-4000-8000-000000000000';
  await send(client, state, 'What is the baggage policy?', { clientMessageId: reused, localId: 'local-a' });
  const conflict = await send(client, state, 'Can I bring a pet?', { clientMessageId: reused, localId: 'local-b' });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.result.code, 'conflict');
  // Still visible, with Retry, instead of being silently dropped.
  const failed = state.items.find((item) => item.kind === 'failed-user');
  assert.equal(failed.body, 'Can I bring a pet?');
  assert.equal(failed.error, AI_CONCIERGE_UNCONFIRMED_COPY);
  assert.deepEqual(view(state.items).slice(-1), ['failed-user:Can I bring a pet?']);
  // That key belongs to the other question, so Retry gets a fresh key and succeeds.
  assert.notEqual(failed.clientMessageId, reused);
  const retried = await send(client, state, failed.body, { clientMessageId: failed.clientMessageId, localId: failed.localId });
  assert.equal(retried.ok, true);
  assert.deepEqual(view(state.items), [
    'user:What is the baggage policy?',
    'assistant:Reply to: What is the baggage policy?',
    'user:Can I bring a pet?',
    'assistant:Reply to: Can I bring a pet?',
  ]);
});

test('duplicate replay (replayed: true) reconciles as success and dismisses the duplicate banner', async () => {
  const server = productionServer();
  const client = clientFor(server);
  const state = { items: [], banner: null };
  const first = await send(client, state, 'What is the baggage policy?');
  state.banner = 'conflict';
  const replay = await send(client, state, 'What is the baggage policy?', { clientMessageId: first.clientMessageId, localId: 'local-replay' });
  assert.equal(replay.ok, true);
  assert.equal(replay.result.data.replayed, true);
  assert.equal(state.banner, null);
  assert.deepEqual(view(state.items), [
    'user:What is the baggage policy?',
    'assistant:Reply to: What is the baggage policy?',
  ]);

  // A 409 for a question history shows as saved (same key, same text) reconciles.
  const second = await send(client, state, 'Can I bring a pet?');
  server.failNext({ status: 409, body: { error: 'Conflict.', code: 'client_message_conflict' } });
  const reconciled = await send(client, state, 'Can I bring a pet?', { clientMessageId: second.clientMessageId, localId: 'local-c' });
  assert.equal(reconciled.result.code, 'conflict');
  assert.equal(reconciled.ok, true);
  assert.equal(state.banner, null);
  assert.equal(state.items.some((item) => item.kind !== 'server'), false);
  assert.equal(conciergeServerMessages(state.items).length, 4);

  // A 409 where the key holds different text: not reconciled, question kept.
  const different = await send(client, state, 'Something else', { clientMessageId: first.clientMessageId, localId: 'local-d' });
  assert.equal(different.ok, false);
  assert.equal(state.banner, 'conflict');
  assert.deepEqual(view(state.items).slice(-1), ['failed-user:Something else']);
});

test('delayed or stale history cannot remove pending messages or newer replies', async () => {
  const server = productionServer();
  const client = clientFor(server);
  const state = { items: [], banner: null };
  await send(client, state, 'What is the baggage policy?');

  // A history request that started before the second send resolves after it.
  const stale = await client.history();
  assert.equal(stale.kind, 'loaded');
  await send(client, state, 'Can I bring a pet?');
  state.items = applyConciergeHistory(state.items, stale.data.messages);
  assert.deepEqual(view(state.items).slice(-2), ['user:Can I bring a pet?', 'assistant:Reply to: Can I bring a pet?']);

  // History arriving while a question is pending keeps the optimistic item.
  state.items = addPendingConciergeMessage(state.items, { localId: 'local-p', clientMessageId: createAiConciergeClientMessageId(() => ''), body: 'Pending question', createdAt: '2026-12-03T16:40:00.000Z' });
  state.items = applyConciergeHistory(state.items, stale.data.messages);
  state.items = applyConciergeHistory(state.items, []);
  assert.deepEqual(view(state.items).slice(-1), ['pending-user:Pending question']);
  assert.equal(conciergeServerMessages(state.items).length, 4);
});

test('Production echoes clientMessageId on the assistant: only the user message reconciles a pending item', () => {
  const key = createAiConciergeClientMessageId(() => '');
  const pending = addPendingConciergeMessage([], { localId: 'local-1', clientMessageId: key, body: 'Question', createdAt: '2026-12-03T16:30:00.000Z' });
  const assistantOnly = { id: 42, conversationId: CONVERSATION_ID, clientMessageId: key, role: 'assistant', body: 'Reply', status: 'answered', createdAt: '2026-12-03T16:30:02.000Z' };
  assert.equal(isConciergeMessagePersisted([assistantOnly], key), false);
  assert.deepEqual(view(applyConciergeHistory(pending, [assistantOnly])), ['assistant:Reply', 'pending-user:Question']);
  const user = { ...assistantOnly, id: 41, role: 'user', body: 'Question', status: null, createdAt: '2026-12-03T16:30:01.000Z' };
  assert.equal(isConciergeMessagePersisted([user, assistantOnly], key), true);
  // History persisted the question before the send resolved: no duplicate bubble.
  assert.deepEqual(view(applyConciergeHistory(pending, [user, assistantOnly])), ['user:Question', 'assistant:Reply']);
  // Both share the key; both are kept (distinct server ids).
  const done = applyConciergeSendSuccess(pending, { localId: 'local-1', userMessage: user, assistantMessage: assistantOnly, supportUrl: null });
  assert.deepEqual(view(done), ['user:Question', 'assistant:Reply']);
});

test('failed sends stay visible; Retry reuses that message key, new questions get a new key', async () => {
  const server = productionServer();
  const client = clientFor(server);
  const state = { items: [], banner: null };
  server.failNext('network');
  const failed = await send(client, state, 'What is the baggage policy?');
  assert.equal(failed.ok, false);
  assert.equal(state.banner, 'network');
  assert.deepEqual(view(state.items), ['failed-user:What is the baggage policy?']);
  assert.deepEqual(server.sent, []);

  server.failNext({ status: 503, body: { error: 'Unavailable.', code: 'unavailable' } });
  const failedAgain = await send(client, state, 'What is the baggage policy?', { clientMessageId: failed.clientMessageId, localId: failed.localId });
  assert.equal(failedAgain.ok, false);
  assert.deepEqual(view(state.items), ['failed-user:What is the baggage policy?']);

  const retried = await send(client, state, 'What is the baggage policy?', { clientMessageId: failed.clientMessageId, localId: failed.localId });
  assert.equal(retried.ok, true);
  assert.equal(retried.clientMessageId, failed.clientMessageId);
  assert.deepEqual(view(state.items), ['user:What is the baggage policy?', 'assistant:Reply to: What is the baggage policy?']);

  const next = await send(client, state, 'Can I bring a pet?');
  assert.notEqual(next.clientMessageId, failed.clientMessageId);
  assert.equal(view(state.items).length, 4);
});

test('support links survive later history merges', () => {
  const key = createAiConciergeClientMessageId(() => '');
  const user = { id: 51, conversationId: CONVERSATION_ID, clientMessageId: key, role: 'user', body: 'Help', status: null, createdAt: '2026-12-03T16:30:01.000Z' };
  const assistant = { ...user, id: 52, role: 'assistant', body: 'Contact support.', status: 'needs_support', createdAt: '2026-12-03T16:30:02.000Z' };
  const sent = applyConciergeSendSuccess([], { localId: 'l', userMessage: user, assistantMessage: assistant, supportUrl: 'https://bluebirdjets.com/contact' });
  const merged = applyConciergeHistory(sent, [user, assistant]);
  assert.equal(merged.find((item) => item.message?.id === 52).supportUrl, 'https://bluebirdjets.com/contact');
});

test('hook wiring: history merges, conflict never drops the question, success clears the banner', () => {
  const hook = read('lib/useAiConcierge.ts');
  assert.doesNotMatch(hook, /setMessages\((serverMessages|cached\.messages)\.map/);
  assert.match(hook, /applyConciergeHistory\(currentMessages, serverMessages\)/);
  assert.match(hook, /applyConciergeHistory\(currentMessages, cached\.messages\)/);
  assert.match(hook, /applyConciergeHistory\(currentMessages, result\.data\.messages\)/);
  assert.match(hook, /isConciergeMessagePersisted\(page, clientMessageId, text\)/);
  assert.match(hook, /isConciergeKeyTakenByOtherMessage\(page, clientMessageId, text\)\s*\?\s*\{ replacementClientMessageId: newClientMessageId\(\) \}/);
  assert.match(hook, /markConciergeSendFailed\(currentMessages, \{\s*localId,\s*error: AI_CONCIERGE_UNCONFIRMED_COPY/);
  assert.match(hook, /applyConciergeSendSuccess\(currentMessages, \{ localId, \.\.\.result \}\);[\s\S]*?setMessage\(null\);\s*setFailure\(null\);/);
  // One submission at a time, per account.
  assert.match(hook, /canSubmitAiConciergeSend\(\{ inFlight: inFlight\.current, body \}\)/);
  assert.match(hook, /if \(accountRef\.current !== accountId\) \{[\s\S]*?setMessages\(\[\]\);/);
});
