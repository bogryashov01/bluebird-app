/**
 * Pure message-list transitions for the AI Concierge chat.
 *
 * Server messages are keyed by their numeric `id`. Local items (pending or
 * failed user messages) are keyed by `localId` and stay visible until the
 * server has persisted a *user* message with the same clientMessageId.
 * Production echoes the user's clientMessageId on the assistant reply too, so
 * reconciliation only ever matches user messages.
 *
 * History pages are merged into the current list, never substituted for it:
 * a late or stale history response can't remove pending messages or newer
 * server messages.
 */

import { mergeAiConciergeMessages, type AiConciergeMessage } from './aiConcierge';

export type AiConciergeUiMessage =
  | {
    kind: 'server';
    message: AiConciergeMessage;
    supportUrl: string | null;
  }
  | {
    kind: 'pending-user';
    localId: string;
    clientMessageId: string;
    body: string;
    createdAt: string;
  }
  | {
    kind: 'failed-user';
    localId: string;
    clientMessageId: string;
    body: string;
    createdAt: string;
    error: string;
  };

type ServerItem = Extract<AiConciergeUiMessage, { kind: 'server' }>;
type LocalItem = Exclude<AiConciergeUiMessage, ServerItem>;

export const AI_CONCIERGE_UNCONFIRMED_COPY =
  'This message couldn’t be confirmed. Tap Retry to send it again.';

export function conciergeServerMessages(items: readonly AiConciergeUiMessage[]): AiConciergeMessage[] {
  return items.filter((item): item is ServerItem => item.kind === 'server').map((item) => item.message);
}

/**
 * True once the server holds the user message sent with this clientMessageId.
 * With `body`, the stored text must match too (a 409 can mean the key holds a
 * different message, which must not count as this question being saved).
 */
export function isConciergeMessagePersisted(
  serverMessages: readonly AiConciergeMessage[],
  clientMessageId: string,
  body?: string,
): boolean {
  return serverMessages.some(
    (message) => message.role === 'user'
      && message.clientMessageId === clientMessageId
      && (body === undefined || message.body.trim() === body.trim()),
  );
}

function compose(
  previous: readonly AiConciergeUiMessage[],
  server: readonly AiConciergeMessage[],
  local: readonly LocalItem[],
  supportUrlOverride?: { id: number; url: string | null },
): AiConciergeUiMessage[] {
  const supportUrls = new Map<number, string | null>();
  for (const item of previous) {
    if (item.kind === 'server') supportUrls.set(item.message.id, item.supportUrl);
  }
  if (supportUrlOverride) supportUrls.set(supportUrlOverride.id, supportUrlOverride.url);
  const serverItems: AiConciergeUiMessage[] = server.map((message) => ({
    kind: 'server',
    message,
    supportUrl: supportUrls.get(message.id) ?? null,
  }));
  const unpersisted = local.filter(
    (item) => !isConciergeMessagePersisted(server, item.clientMessageId, item.body),
  );
  return [...serverItems, ...unpersisted];
}

function localItems(items: readonly AiConciergeUiMessage[]): LocalItem[] {
  return items.filter((item): item is LocalItem => item.kind !== 'server');
}

/** Optimistic user message, shown immediately. A retry replaces its failed item in place. */
export function addPendingConciergeMessage(
  items: readonly AiConciergeUiMessage[],
  pending: { localId: string; clientMessageId: string; body: string; createdAt: string },
): AiConciergeUiMessage[] {
  const others = items.filter((item) => item.kind === 'server' || item.localId !== pending.localId);
  return [...others, { kind: 'pending-user', ...pending }];
}

/**
 * Successful send, including `replayed: true`: merge both returned messages and
 * drop the optimistic item they persist.
 */
export function applyConciergeSendSuccess(
  items: readonly AiConciergeUiMessage[],
  input: {
    localId: string;
    userMessage: AiConciergeMessage;
    assistantMessage: AiConciergeMessage;
    supportUrl: string | null;
  },
): AiConciergeUiMessage[] {
  const server = mergeAiConciergeMessages(conciergeServerMessages(items), [
    input.userMessage,
    input.assistantMessage,
  ]);
  const local = localItems(items).filter((item) => item.localId !== input.localId);
  const supportUrl = input.assistantMessage.status === 'needs_support' ? input.supportUrl : null;
  return compose(items, server, local, { id: input.assistantMessage.id, url: supportUrl });
}

/** History (latest, older, or cached): merged in, never replacing local or newer state. */
export function applyConciergeHistory(
  items: readonly AiConciergeUiMessage[],
  page: readonly AiConciergeMessage[],
): AiConciergeUiMessage[] {
  // Current entries win on equal ids, so a stale page can't regress them.
  const server = mergeAiConciergeMessages(page, conciergeServerMessages(items));
  return compose(items, server, localItems(items));
}

/** True when the server stored a different message under this key (a 409 for a reused key). */
export function isConciergeKeyTakenByOtherMessage(
  serverMessages: readonly AiConciergeMessage[],
  clientMessageId: string,
  body: string,
): boolean {
  return serverMessages.some(
    (message) => message.role === 'user'
      && message.clientMessageId === clientMessageId
      && message.body.trim() !== body.trim(),
  );
}

/**
 * The send failed: keep the question visible for Retry. Retry reuses the
 * original clientMessageId, unless `replacementClientMessageId` is given
 * because that key already belongs to a different message.
 */
export function markConciergeSendFailed(
  items: readonly AiConciergeUiMessage[],
  input: { localId: string; error: string; replacementClientMessageId?: string },
): AiConciergeUiMessage[] {
  return items.map((item) => {
    if (item.kind === 'server' || item.localId !== input.localId) return item;
    return {
      kind: 'failed-user',
      localId: item.localId,
      clientMessageId: input.replacementClientMessageId ?? item.clientMessageId,
      body: item.body,
      createdAt: item.createdAt,
      error: input.error,
    };
  });
}
