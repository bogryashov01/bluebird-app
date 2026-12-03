import React from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  ActivityIndicator, Platform, Alert,
} from 'react-native';
import { router } from 'expo-router';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueryClient } from '@tanstack/react-query';
import { useGetMembership } from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { isLegacyMemberQueryEnabled } from '@/lib/clerkAuthSession';
import { useColors } from '@/hooks/useColors';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { useProductionMembershipPlans } from '@/hooks/useProductionMembershipPlans';
import { useReferralProgram } from '@/hooks/useReferralProgram';
import { StatCard } from '@/components/StatCard';
import { BluebirdLogo } from '@/components/BluebirdLogo';
import {
  getTierLabel,
  TIER_COLORS,
  TIER_ORDER,
} from '@/lib/membershipPlans';
import {
  findProductionPlan,
  formatProductionPlanPrice,
  productionPlanPurchaseNotice,
} from '@/lib/productionMembershipPlans';
import { isLocalFlightReadMode } from '@/lib/productionFlights';
import { ProductionAuthenticatedUnavailableNotice } from '@/components/ProductionAuthenticatedUnavailableNotice';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';
import { useClerkProfile } from '@/lib/clerkProfileCache';
import { getMainBluebirdApiConfigurationOrNull } from '@/lib/mainBluebirdApiConfig';
import {
  getClerkBluebirdProfileEffectDependencies,
  isClerkBluebirdProfileResultCurrent,
} from '@/lib/clerkBluebirdProfile';
import { getClerkNotificationPreferencesQueryKey } from '@/lib/clerkNotificationPreferences';
import { getFullAppDemoMemberOverview } from '@/lib/fullAppDemo';
import { membershipDashboardPhase, presentMemberBenefits, presentMembershipDashboard, type MembershipBalanceRead } from '@/lib/clerkMembershipDesign';
import { membershipCheckoutEntry } from '@/lib/membershipCheckout';
import { classifyMembershipEntitlement } from '@/lib/membershipEntitlement';
import { MembershipJoinView } from '@/components/MembershipJoinView';
import { isMemberConnectionsIntegrationEnabled } from '@/lib/memberConnections';
import {
  cancelDashboardPlusRenewalIntent,
  clearDashboardMembershipCache,
  loadDashboardProductionMembership,
  loadDashboardUpgradeCreditBalances,
  logMembershipDashboardDiagnostic,
  logMembershipDashboardPresentation,
  logMembershipNormalizedFields,
  membershipDiagnostic,
  readFreshDashboardMembership,
  readFreshInternationalPasses,
  readFreshSkipTheLinePasses,
  rememberDashboardMembership,
  rememberInternationalPasses,
  rememberSkipTheLinePasses,
  retainDashboardMembershipForAccount,
  subscribeDashboardMembershipChanged,
  subscribeSkipTheLineBalanceRefresh,
  shouldDisplayDashboardMembership,
  type DashboardMembershipErrorCode,
  type DashboardMembershipProjection,
} from '@/lib/membershipDashboardRead';

// ── Tier config ───────────────────────────────────────────────────────────────
const TIER_META: Record<string, { label: string }> = {
  base:      { label: 'Base' },
  plus:      { label: 'Plus' },
  concierge: { label: 'Family/Corporate' },
};

function fmtUsd(n: number) {
  return `$${Math.round(n).toLocaleString('en-US')}`;
}

type ClerkMembershipLoadState =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string }
  | { kind: 'not_authenticated' }
  | {
      kind: 'loaded' | 'refreshing' | 'stale_error';
      clerkUserId: string;
      membership: DashboardMembershipProjection;
      message?: string;
    };

function membershipLoadErrorMessage(code: DashboardMembershipErrorCode): string {
  if (code === 'network' || code === 'timeout') {
    return 'Bluebird couldn’t be reached. Check your connection and try again.';
  }
  if (code === 'session_expired') {
    return 'Your sign-in has expired. Sign in again, then reopen Membership.';
  }
  return 'Bluebird couldn’t load your membership details.';
}

function formatMembershipDate(value: string | null | undefined): string {
  if (!value) return 'Unavailable';
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

// ── Screen ────────────────────────────────────────────────────────────────────
export default function MembershipScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const { readableColumn } = useResponsiveLayout();
  const { user, authMode, demoMode, clerkMemberResolution } = useAuth();
  const clerkSession = useClerkAuthSnapshot();
  const sharedProfile = useClerkProfile(clerkSession?.userId ?? null);
  const mainApiConfiguration = getMainBluebirdApiConfigurationOrNull();
  const localDemoFlow = demoMode || isLocalFlightReadMode();
  const memberQueryEnabled = !demoMode && isLegacyMemberQueryEnabled({
    authMode,
    localDemoFlow,
    hasLegacyUser: !!user,
  });

  const topPad = Platform.OS === 'web' ? 67 : insets.top;
  const botPad = Platform.OS === 'web' ? 34 : insets.bottom;

  const { data: membership, isLoading, isFetching: membershipFetching, isError, refetch } = useGetMembership({
    query: {
      enabled: !demoMode && memberQueryEnabled,
      queryKey: ['/api/membership', user?.id ?? 'no-local-account'],
    },
  });
  const queryClient = useQueryClient();
  const [clerkMembershipState, setClerkMembershipState] = React.useState<ClerkMembershipLoadState>({ kind: 'loading' });
  const [passBalances, setPassBalances] = React.useState<{
    status: 'loaded' | 'unavailable';
    clerkUserId: string;
    skipTheLine: number | null;
    internationalPass: number | null;
  } | null>(null);
  const referralProgram = useReferralProgram();
  const [clerkMembershipAttempt, setClerkMembershipAttempt] = React.useState(0);
  const [passBalanceRevision, setPassBalanceRevision] = React.useState(0);
  React.useEffect(() => subscribeSkipTheLineBalanceRefresh(() => {
    setPassBalanceRevision((revision) => revision + 1);
  }), []);
  React.useEffect(() => subscribeDashboardMembershipChanged(() => {
    setClerkMembershipAttempt((value) => value + 1);
  }), []);
  const [renewalCancelBusy, setRenewalCancelBusy] = React.useState(false);
  const [renewalCancelError, setRenewalCancelError] = React.useState<string | null>(null);
  const cachedClerkMembership = React.useRef<{
    clerkUserId: string;
    membership: DashboardMembershipProjection;
  } | null>(null);
  const currentClerkIdentity = React.useRef<string | null>(clerkSession?.userId ?? null);
  currentClerkIdentity.current = clerkSession?.userId ?? null;
  const currentClerkSession = React.useRef(clerkSession);
  currentClerkSession.current = clerkSession;
  const cancelScheduledPlusRenewal = React.useCallback(() => {
    const requestedClerkUserId = clerkSession?.userId ?? null;
    if (!mainApiConfiguration || !requestedClerkUserId || renewalCancelBusy) return;
    Alert.alert(
      'Cancel Plus renewal?',
      'Your current membership stays active until the end of this term, then ends without renewing. A canceled renewal can’t be restored in the app.',
      [
        { text: 'Keep renewal', style: 'cancel' },
        {
          text: 'Cancel renewal',
          style: 'destructive',
          onPress: () => {
            setRenewalCancelBusy(true);
            setRenewalCancelError(null);
            void cancelDashboardPlusRenewalIntent({
              configuration: mainApiConfiguration,
              getAccessToken: async () => {
                const active = currentClerkSession.current;
                if (
                  !active ||
                  active.isLoaded !== true ||
                  active.isSignedIn !== true ||
                  active.userId !== requestedClerkUserId
                ) return null;
                return active.getToken();
              },
            }).then((updated) => {
              if (currentClerkIdentity.current !== requestedClerkUserId) return;
              if (!updated) {
                setRenewalCancelError('Bluebird couldn’t cancel the renewal right now. Membership details were refreshed.');
              }
            }).finally(() => setRenewalCancelBusy(false));
          },
        },
      ],
    );
  }, [clerkSession?.userId, mainApiConfiguration, renewalCancelBusy]);
  const membershipRequestDependencies = getClerkBluebirdProfileEffectDependencies({
    configuration: mainApiConfiguration,
    session: clerkSession,
    loadAttempt: clerkMembershipAttempt,
  });
  const loadClerkMembership = React.useCallback(async (signal: AbortSignal) => {
    if (
      authMode !== 'clerk' ||
      !clerkSession?.isLoaded ||
      clerkSession.isSignedIn !== true ||
      !clerkSession.userId
    ) return;
    const requestedClerkUserId = clerkSession.userId;
    retainDashboardMembershipForAccount(requestedClerkUserId);
    const freshMembership = mainApiConfiguration && clerkMembershipAttempt === 0
      ? readFreshDashboardMembership({
          environment: mainApiConfiguration.environment,
          apiBaseUrl: mainApiConfiguration.apiBaseUrl,
          clerkUserId: requestedClerkUserId,
        })
      : null;
    if (freshMembership && mainApiConfiguration) {
      logMembershipDashboardDiagnostic(membershipDiagnostic({
        requestAttempted: false,
        environment: mainApiConfiguration.environment,
        failure: null,
        cacheHit: true,
        parseSucceeded: true,
        hasIsMember: true,
        hasTier: freshMembership.tier !== null,
        hasStatus: freshMembership.status !== null,
        hasPaymentStatus: freshMembership.paymentStatus !== null,
      }));
      const confirmed = { clerkUserId: requestedClerkUserId, membership: freshMembership };
      cachedClerkMembership.current = confirmed;
      setClerkMembershipState({ kind: 'loaded', ...confirmed });
      return;
    }
    const cached = cachedClerkMembership.current?.clerkUserId === requestedClerkUserId
      ? cachedClerkMembership.current
      : null;
    setClerkMembershipState(cached
      ? { kind: 'refreshing', ...cached }
      : { kind: 'loading' });
    try {
      const loaded = await loadDashboardProductionMembership({
        signal,
        configuration: mainApiConfiguration,
        getAccessToken: async () => {
          const activeSession = currentClerkSession.current;
          if (
            !activeSession ||
            activeSession.isLoaded !== true ||
            activeSession.isSignedIn !== true ||
            activeSession.userId !== requestedClerkUserId
          ) return null;
          return activeSession.getToken();
        },
      });
      if (!isClerkBluebirdProfileResultCurrent({
        requestedClerkUserId,
        currentClerkUserId: currentClerkIdentity.current,
        aborted: signal.aborted,
      })) return;
      if (loaded.kind === 'cancelled') return;
      if (loaded.kind === 'not_authenticated') {
        cachedClerkMembership.current = null;
        setClerkMembershipState({ kind: 'not_authenticated' });
        return;
      }
      if (loaded.kind === 'unavailable') {
        cachedClerkMembership.current = null;
        setClerkMembershipState({ kind: 'unavailable' });
        return;
      }
      if (loaded.kind === 'invalid') {
        const message = membershipLoadErrorMessage('schema');
        setClerkMembershipState(cached
          ? { kind: 'stale_error', ...cached, message }
          : { kind: 'error', message });
        return;
      }
      if (loaded.kind === 'error') {
        const message = membershipLoadErrorMessage(loaded.code);
        setClerkMembershipState(cached
          ? { kind: 'stale_error', ...cached, message }
          : { kind: 'error', message });
        return;
      }
      const confirmed = {
        clerkUserId: requestedClerkUserId,
        membership: loaded.membership,
      };
      if (mainApiConfiguration) {
        rememberDashboardMembership({
          environment: mainApiConfiguration.environment,
          apiBaseUrl: mainApiConfiguration.apiBaseUrl,
          clerkUserId: requestedClerkUserId,
          membership: loaded.membership,
        });
      }
      cachedClerkMembership.current = confirmed;
      setClerkMembershipState({ kind: 'loaded', ...confirmed });
    } catch (error) {
      if (signal.aborted || currentClerkIdentity.current !== requestedClerkUserId) return;
      const typed = error as { code?: string; status?: number };
      const message = typed?.code === 'network' || typed?.code === 'timeout'
        ? membershipLoadErrorMessage('network')
        : typed?.code === 'session_expired' || typed?.status === 401
          ? membershipLoadErrorMessage('session_expired')
          : membershipLoadErrorMessage('unavailable');
      setClerkMembershipState(cached
        ? { kind: 'stale_error', ...cached, message }
        : { kind: 'error', message });
    }
  }, [authMode, ...membershipRequestDependencies]);
  const loadPassBalances = React.useCallback(async (signal: AbortSignal) => {
    if (
      authMode !== 'clerk' ||
      !clerkSession?.isLoaded ||
      clerkSession.isSignedIn !== true ||
      !clerkSession.userId ||
      !mainApiConfiguration
    ) return;
    const requestedClerkUserId = clerkSession.userId;
    const freshSkip = clerkMembershipAttempt === 0
      ? readFreshSkipTheLinePasses({
          environment: mainApiConfiguration.environment,
          apiBaseUrl: mainApiConfiguration.apiBaseUrl,
          clerkUserId: requestedClerkUserId,
        })
      : null;
    const freshInternational = clerkMembershipAttempt === 0
      ? readFreshInternationalPasses({
          environment: mainApiConfiguration.environment,
          apiBaseUrl: mainApiConfiguration.apiBaseUrl,
          clerkUserId: requestedClerkUserId,
        })
      : null;
    if (freshSkip) {
      setPassBalances({
        status: 'loaded',
        clerkUserId: requestedClerkUserId,
        skipTheLine: freshSkip.count,
        internationalPass: freshInternational?.count ?? null,
      });
      if (freshInternational) return;
    }
    const loaded = await loadDashboardUpgradeCreditBalances({
      signal,
      configuration: mainApiConfiguration,
      cachedProfiles: [
        queryClient.getQueryData(getClerkNotificationPreferencesQueryKey(
          mainApiConfiguration.environment,
          mainApiConfiguration.apiBaseUrl,
          requestedClerkUserId,
        )),
        queryClient.getQueryData([
          'clerk-home-airport-profile',
          mainApiConfiguration.environment,
          mainApiConfiguration.apiBaseUrl,
          requestedClerkUserId,
        ]),
      ],
      getAccessToken: async () => {
        const activeSession = currentClerkSession.current;
        if (
          !activeSession ||
          activeSession.isLoaded !== true ||
          activeSession.isSignedIn !== true ||
          activeSession.userId !== requestedClerkUserId
        ) return null;
        return activeSession.getToken();
      },
    });
    if (!isClerkBluebirdProfileResultCurrent({
      requestedClerkUserId,
      currentClerkUserId: currentClerkIdentity.current,
      aborted: signal.aborted,
    })) return;
    if (loaded.kind === 'unavailable') {
      setPassBalances((current) => (
        current?.clerkUserId === requestedClerkUserId && current.status === 'loaded' && current.skipTheLine !== null
          ? current
          : { status: 'unavailable', clerkUserId: requestedClerkUserId, skipTheLine: null, internationalPass: null }
      ));
      return;
    }
    rememberSkipTheLinePasses({
      environment: mainApiConfiguration.environment,
      apiBaseUrl: mainApiConfiguration.apiBaseUrl,
      clerkUserId: requestedClerkUserId,
      count: loaded.skipTheLine,
    });
    if (loaded.kind === 'loaded') {
      rememberInternationalPasses({
        environment: mainApiConfiguration.environment,
        apiBaseUrl: mainApiConfiguration.apiBaseUrl,
        clerkUserId: requestedClerkUserId,
        count: loaded.internationalPass,
      });
      setPassBalances({
        status: 'loaded',
        clerkUserId: requestedClerkUserId,
        skipTheLine: loaded.skipTheLine,
        internationalPass: loaded.internationalPass,
      });
      return;
    }
    setPassBalances({
      status: 'loaded',
      clerkUserId: requestedClerkUserId,
      skipTheLine: loaded.skipTheLine,
      internationalPass: null,
    });
  }, [authMode, clerkMembershipAttempt, passBalanceRevision, queryClient, ...membershipRequestDependencies]);
  React.useEffect(() => {
    if (authMode !== 'clerk') return;
    if (!clerkSession?.isLoaded) {
      setClerkMembershipState({ kind: 'loading' });
      return;
    }
    if (clerkSession.isSignedIn !== true || !clerkSession.userId) {
      cachedClerkMembership.current = null;
      clearDashboardMembershipCache();
      setPassBalances(null);
      setClerkMembershipState({ kind: 'not_authenticated' });
      return;
    }
    const controller = new AbortController();
    void loadClerkMembership(controller.signal);
    void loadPassBalances(controller.signal);
    return () => controller.abort();
  }, [authMode, loadClerkMembership, loadPassBalances, ...membershipRequestDependencies]);
  const plansQuery = useProductionMembershipPlans({
    enabled: !demoMode,
  });

  if (authMode === 'clerk') {
    const visibleState = 'clerkUserId' in clerkMembershipState &&
      clerkMembershipState.clerkUserId !== clerkSession?.userId
      ? { kind: 'loading' as const }
      : clerkMembershipState;
    const signedIn = clerkSession?.isSignedIn === true && visibleState.kind !== 'not_authenticated';
    const accountMatchedBalances = passBalances !== null
      && passBalances.clerkUserId === clerkSession?.userId
      ? passBalances
      : null;
    const confirmedMembershipBase = shouldDisplayDashboardMembership({
      signedIn,
      membershipClerkUserId: 'clerkUserId' in visibleState ? visibleState.clerkUserId : null,
      activeClerkUserId: clerkSession?.userId ?? null,
    }) && (
      visibleState.kind === 'loaded' ||
      visibleState.kind === 'refreshing' ||
      visibleState.kind === 'stale_error'
    )
      ? visibleState.membership
      : null;
    const currentPlan = findProductionPlan(
      plansQuery.data,
      confirmedMembershipBase?.tier ?? null,
    );
    const confirmedMembership = confirmedMembershipBase
      ? {
          ...confirmedMembershipBase,
          skipTheLinePasses: accountMatchedBalances?.status === 'loaded' && accountMatchedBalances.skipTheLine !== null
            ? accountMatchedBalances.skipTheLine
            : null,
          internationalPassPasses: accountMatchedBalances?.internationalPass ?? null,
          skipTheLineUnlimited: currentPlan?.skipTheLineUnlimited ?? null,
          internationalUnlimited: currentPlan?.internationalUnlimited ?? null,
        }
      : null;
    const verifiedAccount = 'currentUser' in clerkMemberResolution &&
      clerkMemberResolution.clerkUserId === clerkSession?.userId
      ? clerkMemberResolution.currentUser
      : null;
    const completedAccount = clerkMemberResolution.status === 'profile_complete' &&
      clerkMemberResolution.clerkUserId === clerkSession?.userId
      ? clerkMemberResolution.currentUser
      : null;
    const skipTheLineRead: MembershipBalanceRead = accountMatchedBalances?.status === 'loaded' && accountMatchedBalances.skipTheLine !== null
      ? accountMatchedBalances.skipTheLine
      : accountMatchedBalances?.status === 'unavailable'
        ? 'unavailable'
        : 'loading';
    const referralBalanceRead: MembershipBalanceRead = referralProgram.state.status === 'loaded'
      ? referralProgram.state.snapshot.statistics.balanceCents
      : referralProgram.state.status === 'error'
        ? 'unavailable'
        : 'loading';
    const design = presentMembershipDashboard({
      signedIn,
      verifiedFirstName: sharedProfile?.firstName?.trim() || verifiedAccount?.firstName,
      verifiedLastName: sharedProfile?.lastName?.trim() || verifiedAccount?.lastName,
      membership: confirmedMembership,
      account: completedAccount
        ? {
            resolved: true,
            isMember: completedAccount.isMember,
            memberTier: completedAccount.memberTier,
          }
        : { resolved: false },
      skipTheLineRead,
      referralBalanceRead,
    });
    logMembershipDashboardPresentation(visibleState.kind, design.tierBadge);
    if (confirmedMembership) logMembershipNormalizedFields(confirmedMembership);
    const phase = membershipDashboardPhase({
      sessionLoaded: clerkSession?.isLoaded === true,
      signedIn: clerkSession?.isSignedIn === true,
      load: visibleState.kind === 'refreshing'
        ? 'refreshing'
        : visibleState.kind === 'loaded' || visibleState.kind === 'stale_error'
          ? visibleState.kind
          : visibleState.kind,
    });
    if (phase === 'loading') {
      return (
        <View
          accessibilityLabel="Loading membership"
          style={[styles.root, styles.centered, { backgroundColor: colors.offWhite, paddingTop: topPad }]}
          testID="clerk-membership-loading"
        >
          <View style={[styles.membershipSkeleton, { backgroundColor: colors.muted }]} />
          <View style={[styles.membershipSkeleton, styles.membershipSkeletonShort, { backgroundColor: colors.muted }]} />
          <ActivityIndicator color={colors.primary} />
        </View>
      );
    }
    if (phase === 'signed-out') {
      return (
        <View style={[styles.root, styles.centered, { backgroundColor: colors.offWhite, padding: 28 }]} testID="clerk-membership">
          <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>Membership unavailable</Text>
          <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]}>
            We couldn’t confirm your membership details. Please try again.
          </Text>
          <TouchableOpacity
            onPress={() => setClerkMembershipAttempt((attempt) => attempt + 1)}
            accessibilityRole="button"
            testID="clerk-membership-retry"
          >
            <Text style={[styles.plansLinkText, { color: colors.primary }]}>Try again</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (phase === 'error') {
      return (
        <View style={[styles.root, styles.centered, { backgroundColor: colors.offWhite, padding: 28 }]} testID="clerk-membership">
          <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>Membership unavailable</Text>
          <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]} testID="clerk-membership-error">
            {visibleState.kind === 'error' ? visibleState.message : 'Bluebird couldn’t load your membership details.'}
          </Text>
          <TouchableOpacity
            onPress={() => setClerkMembershipAttempt((attempt) => attempt + 1)}
            accessibilityRole="button"
            testID="clerk-membership-retry"
          >
            <Text style={[styles.plansLinkText, { color: colors.primary }]}>Try again</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (phase === 'empty') {
      return (
        <View style={[styles.root, styles.centered, { backgroundColor: colors.offWhite, padding: 28 }]} testID="clerk-membership-empty">
          <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>No membership details yet</Text>
          <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]}>
            Membership details are unavailable right now.
          </Text>
        </View>
      );
    }
    // Accounts without an active membership get the join / renew experience
    // instead of the member dashboard (card, balances, benefits, management).
    const entitlement = confirmedMembershipBase ? classifyMembershipEntitlement(confirmedMembershipBase) : null;
    if (entitlement?.kind === 'non_member' || entitlement?.kind === 'inactive') {
      return (
        <MembershipJoinView
          variant={entitlement.kind === 'non_member' ? 'never' : entitlement.reason === 'expired' ? 'expired' : 'inactive'}
          catalog={plansQuery.data}
          catalogLoading={plansQuery.isLoading}
          catalogError={plansQuery.isError}
          onRetryCatalog={() => void plansQuery.refetch()}
          topPad={topPad}
          bottomPad={botPad}
        />
      );
    }
    const activeMember = confirmedMembership?.isMember === true
      && confirmedMembership.status === 'active'
      && (confirmedMembership.tier === 'base' || confirmedMembership.tier === 'plus');
    const includedFeatureLabels = (plansQuery.data?.features ?? [])
      .filter((feature) => confirmedMembership?.tier != null && feature.values[confirmedMembership.tier] === true)
      .map((feature) => feature.label);
    const memberBenefits = presentMemberBenefits({
      activeMember,
      connectionsEnabled: isMemberConnectionsIntegrationEnabled(),
      includedFeatureLabels,
    });
    const checkout = membershipCheckoutEntry({
      membership: confirmedMembership,
      availability: plansQuery.data?.availability ?? null,
    });
    const planName = currentPlan?.name ?? design.tierBadge;
    const statIcons = {
      'Skip the Line Passes': (
        <MaterialCommunityIcons name="ticket-confirmation-outline" size={18} color={colors.primary} />
      ),
      'Referral Balance': (
        <MaterialCommunityIcons name="wallet-outline" size={18} color={colors.primary} />
      ),
    } as const;
    return (
      <View style={[styles.root, { backgroundColor: colors.offWhite }]} testID="clerk-membership">
        <ScrollView
          style={{ backgroundColor: colors.offWhite }}
          contentContainerStyle={[styles.scroll, styles.clerkScroll, readableColumn, { paddingTop: topPad + 12, paddingBottom: botPad + 96 }]}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.clerkHeader}>
            <View style={styles.clerkNameRow}>
              <View style={styles.clerkNameCopy}>
                <Text style={[styles.clerkEyebrow, { color: colors.mutedForegroundLight }]}>Your membership</Text>
                <Text
                  style={[styles.headerName, styles.clerkName, { color: colors.textOnSurface }]}
                  testID="clerk-membership-name"
                >
                  {design.displayName}
                </Text>
              </View>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Settings"
                testID="membership-settings"
                onPress={() => router.push('/(tabs)/profile' as any)}
                hitSlop={8}
                style={[styles.clerkSettingsButton, { backgroundColor: colors.surface, borderColor: colors.border }]}
              >
                <Feather name="settings" size={20} color={colors.textOnSurface} />
              </TouchableOpacity>
            </View>
          </View>
          <LinearGradient
            colors={[colors.backgroundMid, colors.primary]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.membershipCard}
            testID="membership-card"
          >
            <View pointerEvents="none" style={styles.cardPattern}>
              <View style={styles.cardArc} />
              <View style={styles.cardArcSmall} />
              <View style={styles.cardRoute} />
            </View>
            <BluebirdLogo variant="full" size="small" testID="membership-card-logo" />
            <Text style={[styles.cardKicker, { color: colors.mutedOnBrand }]}>MEMBERSHIP</Text>
            <Text
              style={[styles.cardPlan, { color: colors.textOnBrand }]}
              testID="clerk-membership-tier"
              accessibilityLabel={`Membership plan, ${planName}`}
            >
              {planName}
            </Text>
          </LinearGradient>
          {visibleState.kind === 'loading' || visibleState.kind === 'refreshing' ? (
            <ActivityIndicator color={colors.primary} style={{ marginBottom: 12 }} testID="clerk-membership-loading" />
          ) : null}
          {visibleState.kind === 'error' || visibleState.kind === 'stale_error' ? (
            <>
              <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight, marginBottom: 8 }]} testID="clerk-membership-error">
                {visibleState.message}
              </Text>
              <TouchableOpacity
                onPress={() => setClerkMembershipAttempt((attempt) => attempt + 1)}
                accessibilityRole="button"
                testID="clerk-membership-retry"
                style={[styles.plansLink, { alignSelf: 'flex-start', paddingTop: 0 }]}
              >
                <Text style={[styles.plansLinkText, { color: colors.primary }]}>Try again</Text>
              </TouchableOpacity>
            </>
          ) : null}
          {visibleState.kind === 'not_authenticated' ? (
            <>
              <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight, marginBottom: 8 }]}>
                We couldn’t confirm your membership details. Please try again.
              </Text>
              <TouchableOpacity
                onPress={() => setClerkMembershipAttempt((attempt) => attempt + 1)}
                accessibilityRole="button"
                testID="clerk-membership-retry"
                style={[styles.plansLink, { alignSelf: 'flex-start', paddingTop: 0 }]}
              >
                <Text style={[styles.plansLinkText, { color: colors.primary }]}>Try again</Text>
              </TouchableOpacity>
            </>
          ) : null}
          {design.statusNote ? (
            <View style={[styles.clerkNoteCard, { backgroundColor: colors.surface }]} testID="clerk-membership-unverified">
              <Text style={[styles.clerkNoteText, { color: colors.mutedForegroundLight }]}>
                {design.statusNote}
              </Text>
            </View>
          ) : null}

          {design.renewalLine ? (
            <View style={[styles.clerkNoteCard, { backgroundColor: colors.surface }]} testID="clerk-membership-renewal">
              <Text style={[styles.clerkNoteText, { color: colors.mutedForegroundLight }]}>
                {design.renewalLine}
              </Text>
              {design.canCancelScheduledRenewal ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  testID="clerk-membership-cancel-renewal"
                  disabled={renewalCancelBusy}
                  onPress={cancelScheduledPlusRenewal}
                  style={[styles.plansLink, { alignSelf: 'flex-start', paddingTop: 8, opacity: renewalCancelBusy ? 0.5 : 1 }]}
                >
                  <Text style={[styles.plansLinkText, { color: colors.primary }]}>
                    {renewalCancelBusy ? 'Canceling renewal…' : 'Cancel Plus renewal'}
                  </Text>
                </TouchableOpacity>
              ) : null}
              {renewalCancelError ? (
                <Text style={[styles.clerkNoteText, { color: colors.destructive, marginTop: 6 }]} testID="clerk-membership-cancel-renewal-error">
                  {renewalCancelError}
                </Text>
              ) : null}
            </View>
          ) : null}

          <View style={styles.statGrid} testID="clerk-membership-stats">
            <View style={styles.statRow}>
              {design.metrics.map((metric) => (
                <StatCard
                  key={metric.label}
                  label={metric.label}
                  value={metric.value}
                  pending={metric.pending}
                  icon={statIcons[metric.label as keyof typeof statIcons]}
                  testID={`membership-stat-${metric.label.toLowerCase().replace(/[^a-z]+/g, '-')}`}
                  accessibilityLabel={metric.accessibilityLabel}
                />
              ))}
            </View>
          </View>

          {memberBenefits.length > 0 ? (
            <View style={styles.benefitSection} testID="membership-benefits">
              <Text style={[styles.sectionTitle, { color: colors.textOnSurface }]}>Your Member Benefits</Text>
              <View style={[styles.benefitCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                {memberBenefits.map((benefit, index) => (
                  <View
                    key={benefit.id}
                    style={[styles.benefitRow, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}
                  >
                    <View style={[styles.benefitIcon, { backgroundColor: colors.secondary }]}>
                      <Feather name={benefit.icon} size={16} color={colors.primary} />
                    </View>
                    <View style={styles.benefitCopy}>
                      <Text style={[styles.benefitTitle, { color: colors.textOnSurface }]}>{benefit.title}</Text>
                      <Text style={[styles.benefitBody, { color: colors.mutedForegroundLight }]}>{benefit.description}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {checkout ? (
            <TouchableOpacity
              testID="membership-checkout-entry"
              accessibilityRole="button"
              accessibilityLabel={checkout.label}
              activeOpacity={0.85}
              onPress={() => router.push(`/membership/checkout?mode=${checkout.mode}` as any)}
              style={[styles.referralCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <View style={styles.referralCopy}>
                <Text style={[styles.referralTitle, { color: colors.textOnSurface }]}>{checkout.title}</Text>
                <Text style={[styles.referralCta, { color: colors.primary }]}>{checkout.label}</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity
            testID="membership-referral-program"
            accessibilityRole="button"
            accessibilityLabel="Referral Program"
            activeOpacity={0.85}
            onPress={() => router.push('/referral' as any)}
            style={[styles.referralCard, { backgroundColor: colors.secondary, borderColor: colors.border }]}
          >
            <View style={[styles.referralIcon, { backgroundColor: colors.surface }]}>
              <Feather name="gift" size={18} color={colors.primary} />
            </View>
            <View style={styles.referralCopy}>
              <Text style={[styles.referralTitle, { color: colors.textOnSurface }]}>Better together.</Text>
              <Text style={[styles.referralBody, { color: colors.mutedForegroundLight }]}>
                Invite friends to Bluebird and earn referral rewards.
              </Text>
              <Text style={[styles.referralCta, { color: colors.primary }]}>Referral Program</Text>
            </View>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  const mem = demoMode ? getFullAppDemoMemberOverview() : membership;
  const currentTier: string | null = mem?.tier ?? null;
  const currentIdx = currentTier ? TIER_ORDER[currentTier] ?? -1 : -1;
  const plans = plansQuery.data?.plans ?? [];
  const nextPublicPlan = currentTier
    ? plans.find((plan) => (TIER_ORDER[plan.tier] ?? -1) > currentIdx)
    : undefined;
  const family = mem?.family;

  const tierLabel = currentTier ? getTierLabel(currentTier, mem?.plans ?? []) : 'Membership';

  if (!localDemoFlow) {
    return (
      <ProductionAuthenticatedUnavailableNotice
        title="Membership status unavailable"
        description="Your membership details are unavailable right now. Public plan information is still available."
        testID="production-membership-unavailable"
        actionLabel="Compare all plans"
        onAction={() => router.push('/membership/plans' as any)}
      />
    );
  }

  if (isLoading && !mem) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.offWhite }]}>
        <ActivityIndicator testID="membership-loading" color={colors.primary} size="large" />
      </View>
    );
  }
  if (!mem) {
    return (
      <View style={[styles.centered, styles.errorState, { backgroundColor: colors.offWhite }]}>
        <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>
          {isError ? 'Membership status unavailable' : 'Membership details unavailable'}
        </Text>
        <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]}>
          {isError
            ? 'We couldn’t confirm your membership. This does not mean your membership has ended.'
            : 'Membership details for this account aren’t available right now.'}
        </Text>
        {isError ? (
          <TouchableOpacity testID="legacy-membership-retry" style={[styles.retryBtn, { backgroundColor: colors.primary }]} onPress={() => refetch()}>
            <Text style={[styles.retryText, { color: colors.primaryForeground }]}>Try again</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity onPress={() => router.push('/membership/plans' as any)} style={styles.plansLink}>
          <Text style={[styles.plansLinkText, { color: colors.primary }]}>Browse public plans</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── Non-member: "join Bluebird" state instead of member stats ──
  if (mem.tier === 'none') {
    return (
      <View style={[styles.root, { backgroundColor: colors.offWhite }]}>
        <ScrollView
          style={{ backgroundColor: colors.offWhite }}
          contentContainerStyle={[styles.scroll, readableColumn, { paddingTop: topPad + 16, paddingBottom: botPad + 80 }]}
          showsVerticalScrollIndicator={false}
        >
          <Text style={[styles.headerName, { color: colors.textOnSurface }]} numberOfLines={1}>
            {user?.name ?? 'Welcome'}
          </Text>
          <View style={[styles.tierPill, { backgroundColor: colors.muted }]}>
            <Text style={[styles.tierPillText, { color: colors.textOnSurface }]} numberOfLines={1}>
              Not a member yet
            </Text>
          </View>

          <TouchableOpacity activeOpacity={0.85} onPress={() => router.push('/membership/join' as any)}>
            <LinearGradient
              colors={['#0A1128', '#1259F2']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1.2 }}
              style={styles.upgradeCard}
            >
              <Text style={styles.upgradeEyebrow}>JOIN BLUEBIRD</Text>
              <Text style={styles.upgradeTitle}>Bluebird Membership</Text>
              <Text style={styles.upgradeBody}>
                Your access to exclusive private aviation. Review verified public plans and benefits below.
              </Text>
              <View style={[styles.upgradeBtn, { backgroundColor: colors.surface }]}>
                <Text style={[styles.upgradeBtnText, { color: colors.textOnSurface }]}>Browse plans</Text>
              </View>
            </LinearGradient>
          </TouchableOpacity>

          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-skip-line">
            <Text style={[styles.usageTitle, { color: colors.textOnSurface }]}>Skip the Line Pass</Text>
            <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight, marginTop: 8 }]}>
              An active membership is required to join a flight queue or use a Skip the Line Pass.
            </Text>
          </View>

          <Text style={[styles.becomeMemberTitle, { color: colors.textOnSurface }]}>Become a member</Text>
          <View style={styles.inlinePlans}>
            {plansQuery.isLoading ? (
              <View testID="membership-catalog-loading" style={[styles.centered, { flex: 0, gap: 8 }]}>
                <ActivityIndicator color={colors.primary} size="large" />
                <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
                  Loading public plans…
                </Text>
              </View>
            ) : plansQuery.isError || !plansQuery.data ? (
              <View style={styles.planLoadError}>
                <Text style={[styles.planLoadErrorText, { color: colors.mutedForegroundLight }]}>
                  Couldn’t load plan information. Please try again.
                </Text>
                <TouchableOpacity
                  style={[styles.retryBtn, { backgroundColor: colors.primary }]}
                  disabled={plansQuery.isFetching}
                  onPress={() => plansQuery.refetch()}
                >
                  {plansQuery.isFetching
                    ? <ActivityIndicator color={colors.primaryForeground} />
                    : <Text style={[styles.retryText, { color: colors.primaryForeground }]}>Try again</Text>}
                </TouchableOpacity>
              </View>
            ) : plans.length === 0 ? (
              <View
                style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                testID="membership-catalog-empty"
              >
                <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
                  No public membership plans are currently listed. Prices, billing periods, and benefits are unavailable.
                </Text>
              </View>
            ) : (
              <>
              {plans.map((plan) => {
                  const planColor = TIER_COLORS[plan.tier as keyof typeof TIER_COLORS] ?? colors.primary;
                  return (
                    <View
                      key={plan.tier}
                      style={[styles.inlinePlanCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
                    >
                      <View style={styles.inlinePlanHeader}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text style={[styles.inlinePlanName, { color: planColor }]}>{plan.name}</Text>
                          <Text style={[styles.inlinePlanPrice, { color: colors.mutedForegroundLight }]}>
                            {formatProductionPlanPrice(plan)}
                          </Text>
                        </View>
                        {plan.highlight && (
                          <Text style={[styles.planHighlight, { color: colors.primary }]}>HIGHLIGHT</Text>
                        )}
                      </View>
                      <Text style={[styles.inlinePlanTagline, { color: colors.mutedForegroundLight }]}>
                        {plan.tagline}
                      </Text>
                      {(plansQuery.data.cardFeatures[plan.tier] ?? []).map((feature) => (
                        <View key={feature} style={styles.inlineFeatureRow}>
                          <Text style={[styles.inlineFeatureCheck, { color: colors.primary }]}>✓</Text>
                          <Text style={[styles.inlineFeatureText, { color: colors.textOnSurface }]}>{feature}</Text>
                        </View>
                      ))}
                      <Text style={[styles.purchaseUnavailable, { color: colors.mutedForegroundLight }]}>
                        Purchases unavailable
                      </Text>
                      <TouchableOpacity
                        testID={`membership-plan-details-${plan.tier}`}
                        accessibilityRole="button"
                        onPress={() => router.push({ pathname: '/upgrade/[tier]', params: { tier: plan.tier } } as any)}
                        style={styles.planDetailsButton}
                      >
                        <Text style={[styles.plansLinkText, { color: colors.primary }]}>View Details</Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}
                <Text style={[styles.planAvailability, { color: colors.mutedForegroundLight }]}>
                  {productionPlanPurchaseNotice(plansQuery.data.availability)}
                </Text>
              </>
            )}
          </View>
          <TouchableOpacity
            activeOpacity={0.7}
            onPress={() => router.push('/membership/plans' as any)}
            style={styles.plansLink}
          >
            <Text style={[styles.plansLinkText, { color: colors.mutedForegroundLight }]}>View full plan comparison</Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  if (!currentTier || TIER_ORDER[currentTier] === undefined) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.offWhite, padding: 28 }]}>
        <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>Membership status unavailable</Text>
        <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]}>
          Your account response did not confirm a supported membership plan.
        </Text>
        <TouchableOpacity onPress={() => router.push('/membership/plans' as any)} style={styles.plansLink}>
          <Text style={[styles.plansLinkText, { color: colors.primary }]}>Browse public plans</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const totalSaved: number = mem.totalSavedUsd ?? 0;
  const lifetimeFlights: number = mem.lifetimeCompletedFlights ?? 0;
  const familyMember = family?.members.find((member) => member.userId === user?.id);
  const linePasses: number | null = familyMember
    ? familyMember.availablePasses
    : Number.isSafeInteger(mem.linePassCount) && mem.linePassCount >= 0
      ? mem.linePassCount
      : null;
  const renewalDate = mem.renewalDate ? formatMembershipDate(mem.renewalDate) : 'Unavailable';
  const allowance: number = mem.annualFlightAllowance ?? 0;
  const usedThisYear: number = mem.flightsThisYear ?? 0;
  const usagePct = allowance > 0 ? Math.min(usedThisYear / allowance, 1) : 0;

  const rows = [
    ...(family ? [{ label: family.role === 'primary' ? 'Manage Family/Corporate' : 'View Family/Corporate', onPress: () => router.push('/membership/family' as any) }] : []),
    { label: 'AI Concierge',     onPress: () => router.push('/concierge' as any) },
    { label: 'Referral Program', onPress: () => router.push('/referral' as any) },
    { label: 'Payment Methods',  onPress: () => router.push('/account/payment-methods' as any) },
  ];

  return (
    <View
      testID={demoMode ? 'full-app-demo-membership' : undefined}
      style={[styles.root, { backgroundColor: colors.offWhite }]}
    >
      <ScrollView
        style={{ backgroundColor: colors.offWhite }}
        contentContainerStyle={[styles.scroll, readableColumn, { paddingTop: topPad + 16, paddingBottom: botPad + 80 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Header: name + dark tier pill ── */}
        <Text style={[styles.headerName, { color: colors.textOnSurface }]} numberOfLines={1}>
          Membership
        </Text>
        {demoMode ? (
          <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
            Sample membership · Base · Active · Local demo data only
          </Text>
        ) : null}
        <View style={[styles.tierPill, { backgroundColor: colors.backgroundMid }]}>
          <Text style={[styles.tierPillText, { color: colors.primaryForeground }]} numberOfLines={1}>
            {tierLabel} Member
          </Text>
        </View>
        {membershipFetching ? (
          <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight, marginBottom: 10 }]}>
            Refreshing account membership…
          </Text>
        ) : null}

        {/* ── Lifetime membership value ── */}
        <View style={[styles.valueCard, { backgroundColor: colors.backgroundMid }]}>
          <Text style={[styles.valueEyebrow, { color: colors.mutedOnBrand }]}>TOTAL SAVED</Text>
          <Text
            style={[styles.valueAmount, { color: colors.textOnBrand }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            {fmtUsd(totalSaved)}
          </Text>
          <Text style={[styles.valueCopy, { color: colors.mutedOnBrand }]}>
            Estimated private-flight value received on completed Bluebird flights, compared with
            booking those charter flights outside your membership. Not cash or referral credit.
          </Text>
        </View>

        {/* ── Supporting membership stats ── */}
        <View style={styles.statRow}>
          <StatCard label="Flights Taken" value={lifetimeFlights} />
          <StatCard label="Renewal" value={renewalDate} />
        </View>
        <View style={[styles.statRow, { marginTop: 10 }]}>
          <StatCard label="Skip the Line Passes" value={linePasses ?? 'Unavailable'} />
        </View>
        <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-skip-line">
          <Text style={[styles.usageTitle, { color: colors.textOnSurface }]}>Skip the Line Pass</Text>
          <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight, marginTop: 8 }]}>
            {linePasses === null
              ? 'Pass balance unavailable. We couldn’t verify the balance for this account.'
              : linePasses === 0
                ? 'No passes are currently available on this account.'
                : `${linePasses} account-confirmed pass${linePasses === 1 ? '' : 'es'} available.`}
          </Text>
          <TouchableOpacity
            testID="membership-view-flights"
            accessibilityRole="button"
            onPress={() => router.push('/(tabs)/discover' as any)}
            style={styles.planDetailsButton}
          >
            <Text style={[styles.plansLinkText, { color: colors.primary }]}>View eligible flights</Text>
          </TouchableOpacity>
        </View>
        {Array.isArray(mem.features) && mem.features.length > 0 ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-benefits">
            <Text style={[styles.usageTitle, { color: colors.textOnSurface }]}>Available benefits</Text>
            {mem.features.map((feature) => (
              <View key={feature} style={styles.inlineFeatureRow}>
                <Text style={[styles.inlineFeatureCheck, { color: colors.primary }]}>✓</Text>
                <Text style={[styles.inlineFeatureText, { color: colors.textOnSurface }]}>{feature}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {isError ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
              Membership refresh failed. The last verified account details are still shown.
            </Text>
            <TouchableOpacity accessibilityRole="button" testID="legacy-membership-retry" onPress={() => refetch()}>
              <Text style={[styles.plansLinkText, { color: colors.primary }]}>Try again</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {/* ── This Year's Usage ── */}
        <View style={[styles.usageCard, { backgroundColor: colors.surface }]}>
          <View style={styles.usageHeader}>
            <Text style={[styles.usageTitle, { color: colors.textOnSurface }]}>This Year's Usage</Text>
            <Text style={[styles.usageCount, { color: colors.mutedForegroundLight }]}>
              {usedThisYear} / {allowance} flights
            </Text>
          </View>
          <View style={[styles.usageTrack, { backgroundColor: colors.muted }]}>
            <View style={[styles.usageFill, { backgroundColor: colors.primary, width: `${usagePct * 100}%` }]} />
          </View>
        </View>

        {/* ── Pending change banner ── */}
        {mem.pendingTier && (
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={() => router.push('/membership/manage' as any)}
            style={[styles.pendingBanner, { backgroundColor: colors.surface, borderColor: colors.border }]}
          >
            <Text style={[styles.pendingBannerTitle, { color: colors.textOnSurface }]}>
              {mem.pendingTier === 'cancelled'
                ? `Membership cancels on ${mem.renewalDate}`
                : `Changes to ${TIER_META[mem.pendingTier]?.label ?? mem.pendingTier} on ${mem.renewalDate}`}
            </Text>
            <Text style={[styles.pendingBannerSub, { color: colors.mutedForegroundLight }]}>
              You keep your {tierLabel} benefits until then. Tap to review or keep your plan.
            </Text>
          </TouchableOpacity>
        )}

        {/* ── Upgrade / status card ── */}
        {!family && nextPublicPlan ? (
          <View>
            <LinearGradient
              colors={['#0A1128', '#1259F2']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1.2 }}
              style={styles.upgradeCard}
            >
              <Text style={styles.upgradeEyebrow}>UPGRADE</Text>
              <Text style={styles.upgradeTitle}>{tierLabel} → {nextPublicPlan.name}</Text>
              <Text style={styles.upgradeBody}>
                {formatProductionPlanPrice(nextPublicPlan)} · {nextPublicPlan.tagline}
              </Text>
              <Text style={[styles.upgradeUnavailable, { color: colors.primaryForeground }]}>
                Membership purchases are unavailable.
              </Text>
            </LinearGradient>
          </View>
        ) : !family && plansQuery.isLoading ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-catalog-loading">
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
              Loading public plan details…
            </Text>
          </View>
        ) : !family && plansQuery.data?.plans.length === 0 ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-catalog-empty">
            <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
              No public membership plans are currently listed. No higher plan price or benefits are available.
            </Text>
          </View>
        ) : !family && plansQuery.data ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.catalogStatusText, { color: colors.textOnSurface }]}>
              No higher plan is currently listed in the public catalog.
            </Text>
          </View>
        ) : !family && plansQuery.isError ? (
          <View style={[styles.catalogStatusCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.catalogStatusText, { color: colors.mutedForegroundLight }]}>
              Production plan details couldn’t be loaded.
            </Text>
            <TouchableOpacity disabled={plansQuery.isFetching} onPress={() => plansQuery.refetch()}>
              {plansQuery.isFetching
                ? <ActivityIndicator color={colors.primary} />
                : <Text style={[styles.plansLinkText, { color: colors.primary }]}>Retry loading plans</Text>}
            </TouchableOpacity>
          </View>
        ) : family ? (
          <LinearGradient
            colors={['#0A1128', '#1259F2']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1.2 }}
            style={styles.upgradeCard}
          >
            <Text style={styles.upgradeEyebrow}>ELITE STATUS</Text>
            <Text style={styles.upgradeTitle}>Family/Corporate household</Text>
            <Text style={styles.upgradeBody}>
              {family.role === 'primary'
                ? 'Manage four total memberships and allocate one shared pool of seven annual Skip the Line passes.'
                : `You have Family Plus access and ${family.members?.[0]?.availablePasses ?? 0} assigned Skip the Line passes.`}
            </Text>
            <View style={[styles.upgradeBtn, { backgroundColor: colors.surface }]}>
              <Text style={[styles.upgradeBtnText, { color: colors.textOnSurface }]}>Open Family management</Text>
            </View>
          </LinearGradient>
        ) : (
          <View style={styles.memberPlanLoading}>
            <ActivityIndicator color={colors.primary} />
          </View>
        )}

        {/* ── Compare plans link ── */}
        <TouchableOpacity
          activeOpacity={0.7}
          onPress={() => router.push('/membership/plans' as any)}
          style={styles.plansLink}
        >
          <Text style={[styles.plansLinkText, { color: colors.mutedForegroundLight }]}>Compare all plans</Text>
        </TouchableOpacity>

        {/* ── Grouped link list ── */}
        <View style={[styles.linkCard, { backgroundColor: colors.surface }]}>
          {rows.map((row, i) => (
            <TouchableOpacity
              key={row.label}
              testID={row.label === 'Referral Program' ? 'membership-referral-program' : undefined}
              activeOpacity={0.7}
              onPress={row.onPress}
              style={[styles.linkRow, i > 0 && { borderTopWidth: 1, borderTopColor: colors.separator }]}
            >
              <Text style={[styles.linkLabel, { color: colors.textOnSurface }]}>{row.label}</Text>
              <Text style={[styles.linkChevron, { color: colors.mutedForegroundLight }]}>›</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12, paddingHorizontal: 28 },
  membershipSkeleton: { width: '72%', height: 18, borderRadius: 8 },
  membershipSkeletonShort: { width: '46%', height: 14 },
  errorState: { paddingHorizontal: 28 },
  errorTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 18, textAlign: 'center' },
  errorBody: { fontFamily: 'Inter_400Regular', fontSize: 14, textAlign: 'center', marginTop: 6 },
  retryBtn: { borderRadius: 999, paddingHorizontal: 22, paddingVertical: 11, marginTop: 16 },
  retryText: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  scroll: { paddingHorizontal: 16 },

  headerName: { fontFamily: 'Inter_700Bold', fontSize: 28, letterSpacing: -0.4 },
  tierPill: {
    borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6,
    alignSelf: 'flex-start', marginTop: 8, marginBottom: 20,
  },
  tierPillText: { fontFamily: 'Inter_600SemiBold', fontSize: 12 },

  statRow: { flexDirection: 'row', gap: 10 },
  statGrid: { gap: 10, marginBottom: 14 },
  valueCard: {
    borderRadius: 24,
    paddingHorizontal: 20,
    paddingVertical: 22,
    marginBottom: 10,
  },
  valueEyebrow: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 11,
    letterSpacing: 1.2,
    marginBottom: 6,
  },
  valueAmount: {
    fontFamily: 'Inter_700Bold',
    fontSize: 42,
    letterSpacing: -1.2,
  },
  valueCopy: {
    fontFamily: 'Inter_400Regular',
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 10,
    maxWidth: 520,
  },

  usageCard: {
    borderRadius: 18, padding: 16, marginTop: 18,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowRadius: 12, shadowOpacity: 0.04, elevation: 2,
  },
  usageHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  usageTitle: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  usageCount: { fontFamily: 'Inter_500Medium', fontSize: 12.5 },
  usageTrack: { height: 8, borderRadius: 999, overflow: 'hidden' },
  usageFill: { height: 8, borderRadius: 999 },

  pendingBanner: { borderRadius: 18, borderWidth: 1, padding: 16, marginTop: 18 },
  pendingBannerTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 14.5, marginBottom: 4 },
  pendingBannerSub: { fontFamily: 'Inter_400Regular', fontSize: 12.5, lineHeight: 18 },

  upgradeCard: { borderRadius: 24, padding: 22, marginTop: 18 },
  dashboardUpgrade: { borderRadius: 20, padding: 16, marginTop: 2 },
  dashboardUpgradeTitle: { fontFamily: 'Inter_700Bold', fontSize: 20, color: '#FFFFFF', marginBottom: 6 },
  upgradeEyebrow: {
    fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.4,
    color: 'rgba(255,255,255,0.65)', marginBottom: 8,
  },
  upgradeTitle: { fontFamily: 'Inter_700Bold', fontSize: 22, color: '#FFFFFF', marginBottom: 6 },
  upgradeBody: {
    fontFamily: 'Inter_400Regular', fontSize: 13.5, lineHeight: 19,
    color: 'rgba(255,255,255,0.78)', marginBottom: 18,
  },
  upgradeBtn: { borderRadius: 999, paddingVertical: 13, paddingHorizontal: 24, alignSelf: 'flex-start' },
  upgradeBtnText: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },

  plansLink: { alignSelf: 'center', paddingVertical: 14 },
  plansLinkText: { fontFamily: 'Inter_500Medium', fontSize: 13, textDecorationLine: 'underline' },
  planDetailsButton: { alignSelf: 'flex-start', paddingTop: 12, paddingBottom: 4 },

  becomeMemberTitle: { fontFamily: 'Inter_700Bold', fontSize: 20, marginTop: 22, marginBottom: 10 },
  inlinePlans: { gap: 12 },
  inlinePlanCard: {
    borderRadius: 18, borderWidth: 1, padding: 16,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowRadius: 12, shadowOpacity: 0.04, elevation: 2,
  },
  inlinePlanHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 10 },
  inlinePlanName: { fontFamily: 'Inter_700Bold', fontSize: 18 },
  inlinePlanPrice: { fontFamily: 'Inter_500Medium', fontSize: 13, marginTop: 2 },
  inlinePlanTagline: { fontFamily: 'Inter_400Regular', fontSize: 12.5, lineHeight: 18, marginBottom: 8 },
  planHighlight: { fontFamily: 'Inter_700Bold', fontSize: 10, letterSpacing: 0.8 },
  inlineFeatureRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  inlineFeatureCheck: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  inlineFeatureText: { fontFamily: 'Inter_400Regular', fontSize: 13, flex: 1 },
  planLoadError: { alignItems: 'center', paddingVertical: 14 },
  planLoadErrorText: { fontFamily: 'Inter_400Regular', fontSize: 13, textAlign: 'center' },
  planAvailability: { fontFamily: 'Inter_500Medium', fontSize: 12, textAlign: 'center', paddingVertical: 6 },
  purchaseUnavailable: { fontFamily: 'Inter_600SemiBold', fontSize: 12, marginTop: 10 },
  upgradeUnavailable: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  catalogStatusCard: { borderRadius: 18, borderWidth: 1, padding: 16, marginTop: 18 },
  catalogStatusText: { fontFamily: 'Inter_500Medium', fontSize: 13, lineHeight: 19 },
  memberPlanLoading: { alignItems: 'center', paddingVertical: 24 },
  clerkMembershipDetails: { marginTop: 14, borderTopWidth: 1 },
  clerkMembershipDetailRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start',
    gap: 14, paddingVertical: 10, borderBottomWidth: 1,
  },
  clerkMembershipDetailLabel: { fontFamily: 'Inter_400Regular', fontSize: 12.5, flex: 1 },
  clerkMembershipDetailValue: { fontFamily: 'Inter_500Medium', fontSize: 13, flex: 1, textAlign: 'right' },
  clerkMembershipEvents: { marginTop: 16, gap: 7 },

  clerkScroll: { paddingHorizontal: 20, gap: 12 },
  clerkHeader: { gap: 8 },
  clerkNameRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  clerkNameCopy: { flex: 1, gap: 4 },
  clerkEyebrow: { fontFamily: 'Inter_500Medium', fontSize: 13, letterSpacing: 0.2 },
  clerkName: { fontSize: 30, lineHeight: 36, letterSpacing: -0.5 },
  clerkSettingsButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  membershipCard: {
    borderRadius: 24,
    minHeight: 168,
    paddingHorizontal: 20,
    paddingVertical: 18,
    overflow: 'hidden',
    justifyContent: 'space-between',
    gap: 18,
  },
  cardPattern: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  cardArc: {
    position: 'absolute',
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    right: -70,
    top: -80,
  },
  cardArcSmall: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    right: -20,
    bottom: -50,
  },
  cardRoute: {
    position: 'absolute',
    width: 120,
    height: 1,
    backgroundColor: 'rgba(255,255,255,0.28)',
    left: 20,
    bottom: 28,
  },
  cardKicker: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 11,
    letterSpacing: 1.4,
  },
  cardPlan: {
    fontFamily: 'Inter_700Bold',
    fontSize: 28,
    lineHeight: 34,
    letterSpacing: -0.4,
  },
  sectionTitle: { fontFamily: 'Inter_700Bold', fontSize: 18, letterSpacing: -0.3, marginBottom: 10 },
  benefitSection: { marginTop: 6 },
  benefitCard: { borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  benefitRow: { flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 12, alignItems: 'flex-start' },
  benefitIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  benefitCopy: { flex: 1, gap: 2 },
  benefitTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 15, lineHeight: 20 },
  benefitBody: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18 },
  referralCard: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'flex-start',
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    marginTop: 4,
  },
  referralIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  referralCopy: { flex: 1, gap: 4 },
  referralTitle: { fontFamily: 'Inter_700Bold', fontSize: 18, letterSpacing: -0.3 },
  referralBody: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  referralCta: { fontFamily: 'Inter_600SemiBold', fontSize: 14, marginTop: 4 },
  clerkTierPill: { marginTop: 0, marginBottom: 0, paddingHorizontal: 14, paddingVertical: 7 },
  clerkNoteCard: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14 },
  clerkNoteText: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  clerkPlanCard: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 14 },
  clerkPlanTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 15, marginBottom: 4 },
  clerkPlanBody: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  clerkLinkCard: { marginTop: 0 },

  linkCard: {
    borderRadius: 18, overflow: 'hidden', marginTop: 4,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowRadius: 12, shadowOpacity: 0.04, elevation: 2,
  },
  linkRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 16,
  },
  linkCopy: { flex: 1, marginRight: 12, gap: 2 },
  linkLabel: { fontFamily: 'Inter_600SemiBold', fontSize: 16 },
  linkHint: { fontFamily: 'Inter_400Regular', fontSize: 13 },
  linkChevron: { fontSize: 22, fontFamily: 'Inter_400Regular', lineHeight: 22 },
});
