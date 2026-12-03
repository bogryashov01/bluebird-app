import React from 'react';
import { AppState, Linking } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Crypto from 'expo-crypto';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';
import { isClerkBluebirdProfileResultCurrent } from '@/lib/clerkBluebirdProfile';
import { getMainBluebirdApiConfigurationOrNull } from '@/lib/mainBluebirdApiConfig';
import {
  aiConciergeFailureCopy,
  canSubmitAiConciergeSend,
  clearAiConciergeCache,
  createAiConciergeClient,
  createAiConciergeClientMessageId,
  isAiConciergeIntegrationEnabled,
  readAiConciergeSnapshot,
  rememberAiConciergeSnapshot,
  retainAiConciergeForAccount,
  type AiConciergeFailure,
  type AiConciergeMessage,
} from '@/lib/aiConcierge';
import {
  AI_CONCIERGE_UNCONFIRMED_COPY,
  addPendingConciergeMessage,
  applyConciergeHistory,
  applyConciergeSendSuccess,
  conciergeServerMessages,
  isConciergeKeyTakenByOtherMessage,
  isConciergeMessagePersisted,
  markConciergeSendFailed,
  type AiConciergeUiMessage,
} from '@/lib/aiConciergeMessageState';
import { EXTERNAL_RESOURCE_OPEN_ERROR } from '@/lib/supportResources';

export type { AiConciergeUiMessage };

/** Hermes has no crypto.randomUUID; expo-crypto provides a native v4 UUID. */
function newClientMessageId(): string {
  return createAiConciergeClientMessageId(() => Crypto.randomUUID());
}

function useForeground(): boolean {
  const [foreground, setForeground] = React.useState(AppState.currentState === 'active');
  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
    });
    return () => subscription.remove();
  }, []);
  return foreground;
}

export function useAiConcierge() {
  const enabled = isAiConciergeIntegrationEnabled();
  const session = useClerkAuthSnapshot();
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const accountId = session?.isLoaded === true && session.isSignedIn === true ? session.userId : null;
  const accountRef = React.useRef(accountId);
  const generationRef = React.useRef(0);
  const foreground = useForeground();
  const [focused, setFocused] = React.useState(false);
  const [messages, setMessages] = React.useState<AiConciergeUiMessage[]>([]);
  const [nextBefore, setNextBefore] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<'disabled' | 'signed-out' | 'loading' | 'ready' | 'error'>(
    !enabled ? 'disabled' : accountId ? 'loading' : 'signed-out',
  );
  const [message, setMessage] = React.useState<string | null>(null);
  /** Code behind `message`, so the screen can offer the right action. */
  const [failure, setFailure] = React.useState<AiConciergeFailure | null>(null);
  const [sending, setSending] = React.useState(false);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const inFlight = React.useRef(false);
  const pendingClientMessageId = React.useRef<string | null>(null);
  const messagesRef = React.useRef(messages);
  messagesRef.current = messages;

  if (accountRef.current !== accountId) {
    accountRef.current = accountId;
    generationRef.current += 1;
    pendingClientMessageId.current = null;
    inFlight.current = false;
    setMessages([]);
    setNextBefore(null);
    setMessage(null);
    setFailure(null);
    setSending(false);
    setLoadingOlder(false);
    setStatus(!enabled ? 'disabled' : accountId ? 'loading' : 'signed-out');
  }

  const current = React.useCallback((requestedAccountId: string, requestedGeneration: number) => {
    return requestedGeneration === generationRef.current && isClerkBluebirdProfileResultCurrent({
      requestedClerkUserId: requestedAccountId,
      currentClerkUserId: accountRef.current,
      aborted: false,
    });
  }, []);

  const clientForAccount = React.useCallback(() => {
    if (!enabled) {
      return createAiConciergeClient({
        enabled: false,
        environment: 'production',
        baseUrl: 'https://bluebirdjets.com/api',
        getAccessToken: async () => null,
      });
    }
    const configuration = getMainBluebirdApiConfigurationOrNull();
    if (!configuration) return null;
    return createAiConciergeClient({
      enabled: true,
      environment: configuration.environment,
      baseUrl: configuration.apiBaseUrl,
      getAccessToken: () => sessionRef.current?.getToken() ?? Promise.resolve(null),
    });
  }, [enabled]);

  const remember = React.useCallback((
    requestedAccountId: string,
    nextMessages: AiConciergeMessage[],
    cursor: string | null,
  ) => {
    const configuration = getMainBluebirdApiConfigurationOrNull();
    if (!configuration) return;
    rememberAiConciergeSnapshot({
      clerkUserId: requestedAccountId,
      environment: configuration.environment,
      apiBaseUrl: configuration.apiBaseUrl,
      messages: nextMessages,
      nextBefore: cursor,
    });
  }, []);

  /** Returns the loaded page, or null. Merges into the list; never drops pending or newer messages. */
  const loadLatest = React.useCallback(async (
    requestedAccountId: string,
    requestedGeneration: number,
  ): Promise<AiConciergeMessage[] | null> => {
    if (!enabled) {
      clearAiConciergeCache();
      return null;
    }
    const configuration = getMainBluebirdApiConfigurationOrNull();
    const client = clientForAccount();
    if (!configuration || !client) {
      if (current(requestedAccountId, requestedGeneration)) {
        setStatus('error');
        setMessage(aiConciergeFailureCopy('configuration'));
        setFailure('configuration');
      }
      return null;
    }
    retainAiConciergeForAccount(requestedAccountId);
    const result = await client.history({ limit: 50 });
    if (!current(requestedAccountId, requestedGeneration)) return null;
    if (result.kind === 'disabled') {
      clearAiConciergeCache();
      setMessages([]);
      setNextBefore(null);
      setStatus('disabled');
      return null;
    }
    if (result.kind === 'error') {
      if (result.code === 'cancelled') return null;
      const cached = readAiConciergeSnapshot({
        environment: configuration.environment,
        apiBaseUrl: configuration.apiBaseUrl,
        clerkUserId: requestedAccountId,
      });
      if (cached) {
        setMessages((currentMessages) => applyConciergeHistory(currentMessages, cached.messages));
        setNextBefore((cursor) => cursor ?? cached.nextBefore);
        setStatus('ready');
      } else {
        setStatus(messagesRef.current.length > 0 ? 'ready' : 'error');
      }
      setMessage(aiConciergeFailureCopy(result.code));
      setFailure(result.code);
      return null;
    }
    const serverMessages = result.data.messages;
    const cursor = result.data.nextBefore;
    setMessages((currentMessages) => {
      const next = applyConciergeHistory(currentMessages, serverMessages);
      remember(requestedAccountId, conciergeServerMessages(next), cursor);
      return next;
    });
    // Keep an older cursor already reached via "load older".
    setNextBefore((existing) => (existing !== null && cursor !== null && Number(existing) < Number(cursor) ? existing : cursor));
    setStatus('ready');
    setMessage(null);
    setFailure(null);
    return serverMessages;
  }, [clientForAccount, current, enabled, remember]);

  useFocusEffect(React.useCallback(() => {
    setFocused(true);
    return () => setFocused(false);
  }, []));

  React.useEffect(() => {
    if (!enabled) {
      clearAiConciergeCache();
      setStatus('disabled');
      setMessages([]);
      setNextBefore(null);
      return;
    }
    if (!accountId) {
      clearAiConciergeCache();
      setStatus('signed-out');
      setMessages([]);
      setNextBefore(null);
      return;
    }
    if (!focused || !foreground) return;
    const requestedAccountId = accountId;
    const requestedGeneration = generationRef.current;
    const configuration = getMainBluebirdApiConfigurationOrNull();
    const cached = configuration
      ? readAiConciergeSnapshot({
        environment: configuration.environment,
        apiBaseUrl: configuration.apiBaseUrl,
        clerkUserId: requestedAccountId,
      })
      : null;
    if (cached) {
      setMessages((currentMessages) => applyConciergeHistory(currentMessages, cached.messages));
      setNextBefore((cursor) => cursor ?? cached.nextBefore);
      setStatus('ready');
    }
    void loadLatest(requestedAccountId, requestedGeneration);
  }, [accountId, enabled, focused, foreground, loadLatest]);

  const loadOlder = React.useCallback(async () => {
    if (!enabled || !accountId || !nextBefore || loadingOlder || inFlight.current) return;
    const client = clientForAccount();
    if (!client) return;
    const requestedAccountId = accountId;
    const requestedGeneration = generationRef.current;
    setLoadingOlder(true);
    try {
      const result = await client.history({ before: nextBefore, limit: 50 });
      if (!current(requestedAccountId, requestedGeneration)) return;
      if (result.kind !== 'loaded') {
        if (result.kind === 'error' && result.code !== 'cancelled') {
          setMessage(aiConciergeFailureCopy(result.code));
          setFailure(result.code);
        }
        return;
      }
      setMessages((currentMessages) => {
        const next = applyConciergeHistory(currentMessages, result.data.messages);
        remember(requestedAccountId, conciergeServerMessages(next), result.data.nextBefore);
        return next;
      });
      setNextBefore(result.data.nextBefore);
      setMessage(null);
      setFailure(null);
    } finally {
      if (accountRef.current === requestedAccountId) setLoadingOlder(false);
    }
  }, [accountId, clientForAccount, current, enabled, loadingOlder, nextBefore, remember]);

  const applySendSuccess = React.useCallback((
    requestedAccountId: string,
    localId: string,
    result: {
      userMessage: AiConciergeMessage;
      assistantMessage: AiConciergeMessage;
      supportUrl: string | null;
    },
  ) => {
    // replayed: true is the same reconciliation: the returned pair is persisted.
    setMessages((currentMessages) => {
      const next = applyConciergeSendSuccess(currentMessages, { localId, ...result });
      remember(requestedAccountId, conciergeServerMessages(next), nextBefore);
      return next;
    });
    setMessage(null);
    setFailure(null);
  }, [nextBefore, remember]);

  const send = React.useCallback(async (
    body: string,
    existing?: { localId: string; clientMessageId: string; createdAt: string },
  ): Promise<boolean> => {
    if (!enabled || !accountId) return false;
    if (!canSubmitAiConciergeSend({ inFlight: inFlight.current, body })) return false;
    const client = clientForAccount();
    if (!client) {
      setMessage(aiConciergeFailureCopy('configuration'));
      setFailure('configuration');
      return false;
    }
    const text = body.trim();
    // New message: fresh key. Retry of that failed message: its original key.
    const clientMessageId = existing?.clientMessageId ?? newClientMessageId();
    const localId = existing?.localId ?? `local-${clientMessageId}`;
    const createdAt = existing?.createdAt ?? new Date().toISOString();
    const requestedAccountId = accountId;
    const requestedGeneration = generationRef.current;

    inFlight.current = true;
    pendingClientMessageId.current = clientMessageId;
    setSending(true);
    setMessages((currentMessages) => addPendingConciergeMessage(currentMessages, {
      localId,
      clientMessageId,
      body: text,
      createdAt,
    }));

    try {
      const result = await client.send({ clientMessageId, body: text });
      if (!current(requestedAccountId, requestedGeneration)) return false;
      if (result.kind === 'disabled') {
        const copy = aiConciergeFailureCopy('configuration');
        setMessages((currentMessages) => markConciergeSendFailed(currentMessages, { localId, error: copy }));
        setMessage(copy);
        setFailure('configuration');
        return false;
      }
      if (result.kind === 'error') {
        if (result.code === 'conflict') {
          // The key is already known to the server. Reconcile from history; the
          // question stays visible (as failed, with Retry) unless it's persisted.
          setMessage(aiConciergeFailureCopy('conflict'));
          setFailure('conflict');
          const page = await loadLatest(requestedAccountId, requestedGeneration);
          if (!current(requestedAccountId, requestedGeneration)) return false;
          if (page && isConciergeMessagePersisted(page, clientMessageId, text)) {
            setMessages((currentMessages) => currentMessages.filter(
              (item) => item.kind === 'server' || item.localId !== localId,
            ));
            setMessage(null);
            setFailure(null);
            return true;
          }
          setMessages((currentMessages) => markConciergeSendFailed(currentMessages, {
            localId,
            error: AI_CONCIERGE_UNCONFIRMED_COPY,
            // The key holds a different message: Retry needs its own key.
            ...(page && isConciergeKeyTakenByOtherMessage(page, clientMessageId, text)
              ? { replacementClientMessageId: newClientMessageId() }
              : {}),
          }));
          setMessage(AI_CONCIERGE_UNCONFIRMED_COPY);
          setFailure('conflict');
          return false;
        }
        const copy = aiConciergeFailureCopy(result.code);
        setMessages((currentMessages) => markConciergeSendFailed(currentMessages, { localId, error: copy }));
        setMessage(copy);
        setFailure(result.code);
        return false;
      }
      applySendSuccess(requestedAccountId, localId, result.data);
      return true;
    } finally {
      if (pendingClientMessageId.current === clientMessageId) {
        pendingClientMessageId.current = null;
        inFlight.current = false;
      }
      if (accountRef.current === requestedAccountId) setSending(false);
    }
  }, [accountId, applySendSuccess, clientForAccount, current, enabled, loadLatest]);

  const retryFailed = React.useCallback(async (localId: string): Promise<boolean> => {
    const failed = messagesRef.current.find((item) => item.kind === 'failed-user' && item.localId === localId);
    if (!failed || failed.kind !== 'failed-user') return false;
    return send(failed.body, {
      localId: failed.localId,
      clientMessageId: failed.clientMessageId,
      createdAt: failed.createdAt,
    });
  }, [send]);

  const openSupport = React.useCallback(async (supportUrl: string | null): Promise<boolean> => {
    if (!supportUrl) return false;
    try {
      await Linking.openURL(supportUrl);
      return true;
    } catch {
      setMessage(EXTERNAL_RESOURCE_OPEN_ERROR);
      return false;
    }
  }, []);

  const refresh = React.useCallback(async () => {
    if (!enabled || !accountId) return;
    await loadLatest(accountId, generationRef.current);
  }, [accountId, enabled, loadLatest]);

  return {
    enabled,
    status,
    message,
    failure,
    messages,
    nextBefore,
    hasOlder: nextBefore !== null,
    sending,
    loadingOlder,
    send,
    retryFailed,
    loadOlder,
    openSupport,
    /** Opens an https link already validated by the reply renderer; same error copy as support links. */
    openLink: openSupport,
    refresh,
  };
}

export type { AiConciergeFailure };
