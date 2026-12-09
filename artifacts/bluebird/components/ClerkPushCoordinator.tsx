import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { router, usePathname } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';
import { isClerkHomeAvailable } from '@/lib/clerkMemberResolution';
import { getMainBluebirdApiConfigurationOrNull } from '@/lib/mainBluebirdApiConfig';
import { CLERK_MEMBER_NAVIGATION_READINESS } from '@/lib/productionAuthState';
import { confirmClerkPushDestination } from '@/lib/clerkPushDestination';
import {
  considerPushResponse,
  parseMemberPushRefresh,
  parseWinnerLifecyclePushRefresh,
  type PushNavigationDecision,
  type QueuedPushResponse,
} from '@/lib/clerkPushNotifications';
import {
  configureClerkForegroundNotifications,
  refreshClerkPushPermission,
  requestClerkPushPermission,
  setClerkPushFocusPath,
  setClerkPushSession,
  syncClerkPushTimeZoneIfChanged,
  syncClerkPushToken,
} from '@/lib/clerkPushRuntime';
import { joinFlightRefreshTargets } from '@/lib/joinFlightPresentation';
import { publishMemberMessageHint } from '@/lib/memberMessageRealtime';

/** Local-only zone check while the app stays active; it sends a request only when the zone changed. */
export const PUSH_TIME_ZONE_CHECK_MS = 5 * 60 * 1000;

function notificationPayload(response: Notifications.NotificationResponse): unknown {
  return response.notification.request.content.data ?? null;
}

function remember(decision: PushNavigationDecision) {
  return decision.consumedIds;
}

export function ClerkPushCoordinator() {
  const { authMode, clerkMemberResolution } = useAuth();
  const session = useClerkAuthSnapshot();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const consumedIds = useRef<string[]>([]);
  const queued = useRef<QueuedPushResponse | null>(null);
  const previousUserId = useRef<string | null>(null);
  const navigationGeneration = useRef(0);
  const readToken = useRef<() => Promise<string | null>>(async () => null);
  const previousTokenReader = useRef<() => Promise<string | null>>(async () => null);
  const sessionGetToken = session?.getToken;
  const sessionLoaded = authMode === 'clerk' && session?.isLoaded === true;
  const signedIn = sessionLoaded && session?.isSignedIn === true && !!session.userId;
  const activeUserId = signedIn ? session?.userId ?? null : null;
  const navigationReady = signedIn && isClerkHomeAvailable(
    clerkMemberResolution,
    CLERK_MEMBER_NAVIGATION_READINESS,
  );
  const configuration = getMainBluebirdApiConfigurationOrNull();

  useEffect(() => {
    configureClerkForegroundNotifications();
  }, []);

  useEffect(() => {
    setClerkPushFocusPath(pathname);
  }, [pathname]);

  useEffect(() => {
    const previous = previousUserId.current;
    const accountChanged = previous !== null && previous !== activeUserId;
    if (accountChanged || (previous !== null && !signedIn)) {
      navigationGeneration.current += 1;
      queued.current = null;
      Notifications.clearLastNotificationResponse();
    }
    previousUserId.current = activeUserId;
    const revokeAccessToken = previousTokenReader.current;
    const currentTokenReader = () => sessionGetToken?.() ?? Promise.resolve(null);
    previousTokenReader.current = currentTokenReader;
    readToken.current = currentTokenReader;
    setClerkPushSession({
      ready: sessionLoaded,
      signedIn,
      clerkUserId: activeUserId,
      getAccessToken: currentTokenReader,
      revokeAccessToken,
    });
  }, [activeUserId, sessionGetToken, sessionLoaded, signedIn]);

  useEffect(() => {
    if (!navigationReady) return;
    void (async () => {
      await requestClerkPushPermission();
      await syncClerkPushToken();
    })();
    let zoneTimer: ReturnType<typeof setInterval> | null = null;
    const stopZoneChecks = () => {
      if (zoneTimer !== null) clearInterval(zoneTimer);
      zoneTimer = null;
    };
    const startZoneChecks = () => {
      stopZoneChecks();
      zoneTimer = setInterval(() => { void syncClerkPushTimeZoneIfChanged(); }, PUSH_TIME_ZONE_CHECK_MS);
    };
    if (AppState.currentState !== 'background') startZoneChecks();
    // Foreground re-reads permission, token and device zone; the sync posts only what changed.
    const subscription = AppState.addEventListener('change', (next) => {
      if (next !== 'active') {
        if (next === 'background') stopZoneChecks();
        return;
      }
      startZoneChecks();
      void refreshClerkPushPermission().then(() => syncClerkPushToken());
    });
    // The device push token can rotate while the app runs: fetch the new Expo token and register it.
    const tokenRotation = Notifications.addPushTokenListener(() => {
      void syncClerkPushToken();
    });
    return () => {
      stopZoneChecks();
      subscription.remove();
      tokenRotation.remove();
    };
  }, [activeUserId, navigationReady]);

  const refreshFromPush = (payload: unknown) => {
    if (!activeUserId) return;
    if (configuration) {
      const signal = parseWinnerLifecyclePushRefresh(payload);
      if (signal) {
        const targets = joinFlightRefreshTargets({
          environment: configuration.environment,
          clerkUserId: activeUserId,
          flightId: signal.flightId,
        });
        if (targets) {
          void queryClient.invalidateQueries({ queryKey: targets.detail });
          void queryClient.invalidateQueries({ queryKey: targets.queue });
          void queryClient.invalidateQueries({ queryKey: targets.myQueues });
          void queryClient.invalidateQueries({ queryKey: targets.trips });
          void queryClient.invalidateQueries({ queryKey: targets.flightList });
        }
      }
    }
    const member = parseMemberPushRefresh(payload);
    if (!member) return;
    if (member.event === 'connection.requested') {
      publishMemberMessageHint({
        kind: 'connection-request',
        clerkUserId: activeUserId,
        connectionId: member.connectionId,
      });
      return;
    }
    if (member.event === 'connection.accepted') {
      publishMemberMessageHint({
        kind: 'connection-accepted',
        clerkUserId: activeUserId,
        connectionId: member.connectionId,
      });
      return;
    }
    if (member.messageId !== null) {
      publishMemberMessageHint({
        kind: 'message',
        clerkUserId: activeUserId,
        conversationId: member.conversationId,
        messageId: member.messageId,
      });
      return;
    }
    publishMemberMessageHint({
      kind: 'conversation',
      clerkUserId: activeUserId,
      conversationId: member.conversationId,
    });
  };

  useEffect(() => {
    if (!signedIn || !activeUserId) return;
    const received = Notifications.addNotificationReceivedListener((notification) => {
      refreshFromPush(notification.request.content.data ?? null);
    });
    return () => received.remove();
  }, [activeUserId, configuration, queryClient, signedIn]);

  useEffect(() => {
    const openIfAuthorized = (decision: PushNavigationDecision) => {
      if (decision.outcome !== 'navigated' || !decision.href) return;
      const href = decision.href;
      const check = decision.accountCheck;
      if (!check || check.kind === 'session') {
        router.push(href);
        Notifications.clearLastNotificationResponse();
        return;
      }
      const activeConfiguration = getMainBluebirdApiConfigurationOrNull();
      if (!activeConfiguration) return;
      const generation = navigationGeneration.current;
      void confirmClerkPushDestination({
        check,
        environment: activeConfiguration.environment,
        baseUrl: activeConfiguration.apiBaseUrl,
        getAccessToken: () => readToken.current(),
      }).then((allowed) => {
        if (navigationGeneration.current !== generation) return;
        if (!allowed) {
          // e.g. a published flight that is no longer available: open Discover instead of nothing.
          if (decision.unavailableHref) {
            router.push(decision.unavailableHref);
            Notifications.clearLastNotificationResponse();
          }
          return;
        }
        router.push(href);
        Notifications.clearLastNotificationResponse();
      }).catch(() => undefined);
    };

    const take = (response: Notifications.NotificationResponse | null) => {
      if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const payload = notificationPayload(response);
      refreshFromPush(payload);
      const decision = considerPushResponse({
        responseId: response.notification.request.identifier,
        payload,
        activeUserId,
        navigationReady,
        consumedIds: consumedIds.current,
        queued: queued.current,
      });
      consumedIds.current = remember(decision);
      queued.current = decision.queued;
      openIfAuthorized(decision);
    };

    if (!sessionLoaded) {
      take(Notifications.getLastNotificationResponse());
      return;
    }
    if (!signedIn) return;

    if (navigationReady && queued.current) {
      const decision = considerPushResponse({
        responseId: queued.current.responseId,
        payload: queued.current.payload,
        activeUserId,
        navigationReady,
        consumedIds: consumedIds.current,
        boundUserId: queued.current.boundUserId,
        queued: null,
      });
      consumedIds.current = decision.consumedIds;
      queued.current = decision.queued;
      openIfAuthorized(decision);
    }

    take(Notifications.getLastNotificationResponse());
    const subscription = Notifications.addNotificationResponseReceivedListener(take);
    return () => subscription.remove();
  }, [activeUserId, configuration, navigationReady, queryClient, sessionLoaded, signedIn]);

  return null;
}
