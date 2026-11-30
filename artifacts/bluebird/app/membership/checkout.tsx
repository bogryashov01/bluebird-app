import React from 'react';
import {
  ActivityIndicator,
  AppState,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useColors } from '@/hooks/useColors';
import { useProductionMembershipPlans } from '@/hooks/useProductionMembershipPlans';
import { MembershipPaymentCollection } from '@/components/MembershipPaymentCollection';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';
import {
  getClerkBluebirdProfileEffectDependencies,
  isClerkBluebirdProfileResultCurrent,
  loadClerkBluebirdMembership,
} from '@/lib/clerkBluebirdProfile';
import { getMainBluebirdApiConfigurationOrNull } from '@/lib/mainBluebirdApiConfig';
import { createMainBluebirdApiIntegration } from '@/lib/mainBluebirdApi';
import {
  fetchActiveMembershipTerms,
  fetchMembershipPaymentConfig,
  formatMembershipTermDate,
  membershipCheckoutClosedMessage,
  membershipCheckoutEntry,
  membershipCheckoutErrorMessage,
  membershipFamilyOptionAvailable,
  membershipQuoteTermEnd,
  membershipTermsAcceptance,
  presentMembershipPricePreview,
  type MembershipPaymentConfig,
  type MembershipPricePresentation,
  type MembershipTermsDocument,
} from '@/lib/membershipCheckout';
import {
  clearPersistedMembershipActivationAttempt,
  loadPersistedMembershipActivationAttempt,
  membershipHandoffRequiresNewQuote,
  membershipMobileHandoffAllowed,
  membershipMobileHandoffErrorMessage,
  MEMBERSHIP_HANDOFF_UNREADABLE_RESPONSE_MESSAGE,
  openMembershipMobileHandoffBrowser,
  persistMembershipActivationAttempt,
  resolveMembershipHandoffPhase,
} from '@/lib/membershipMobileHandoff';
import {
  updateMembershipActivationAttemptStatus,
  type MembershipPaymentPhase,
} from '@/lib/membershipActivation';
import {
  formatProductionPlanPrice,
  type ProductionMembershipPlanCatalog,
  type ProductionPlan,
} from '@/lib/productionMembershipPlans';
import type { ProductionMembership } from '@/lib/productionAuthApi';
import { notifyDashboardMembershipChanged } from '@/lib/membershipDashboardRead';

/** A new browser checkout may start only from these phases. */
const NEW_CHECKOUT_PHASES: ReadonlySet<MembershipPaymentPhase> = new Set(['unavailable', 'declined', 'canceled']);
/** Phases that may still change once Bluebird finishes processing the payment. */
const PENDING_PAYMENT_PHASES: ReadonlySet<MembershipPaymentPhase> = new Set(['processing', 'awaiting_confirmation', 'unknown']);
/** Re-reads after the browser closes, so a confirmation that lands a few seconds later is shown. */
const RETURN_REFRESH_DELAYS_MS = [1000, 2000, 4000, 8000] as const;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'signed_out' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'ready'; clerkUserId: string; membership: ProductionMembership };

function createCheckoutApi(
  configuration: NonNullable<ReturnType<typeof getMainBluebirdApiConfigurationOrNull>>,
  clerkUserId: string,
  sessionRef: React.MutableRefObject<ReturnType<typeof useClerkAuthSnapshot>>,
) {
  return createMainBluebirdApiIntegration({
    configuration,
    tokenProvider: {
      environment: configuration.environment,
      getVerifiedAccessToken: async () => {
        const active = sessionRef.current;
        if (
          !active ||
          active.isLoaded !== true ||
          active.isSignedIn !== true ||
          active.userId !== clerkUserId
        ) return null;
        return active.getToken();
      },
    },
  });
}

export default function MembershipCheckoutScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ activationAttemptId?: string; resumed?: string; tier?: string }>();
  const { authMode, demoMode } = useAuth();
  const clerkSession = useClerkAuthSnapshot();
  // getMainBluebirdApiConfigurationOrNull() returns a new object on every
  // call. refreshAuthoritativePaymentState and the load effect depend on it,
  // so an unstable value re-ran the load effect after every render; its
  // setLoadState({ kind: 'loading' }) then caused the next render ("Maximum
  // update depth exceeded"). The configuration comes from build-time
  // environment values, so one instance per screen is correct.
  const configuration = React.useMemo(() => getMainBluebirdApiConfigurationOrNull(), []);
  const plansQuery = useProductionMembershipPlans({ enabled: !demoMode && authMode === 'clerk' });
  const [loadState, setLoadState] = React.useState<LoadState>({ kind: 'loading' });
  const [attempt, setAttempt] = React.useState(0);
  // A plan chosen on the Membership tab arrives preselected; it can still be changed here.
  const [selectedTier, setSelectedTier] = React.useState<'base' | 'plus' | null>(
    params.tier === 'base' || params.tier === 'plus' ? params.tier : null,
  );
  const [inviteCode, setInviteCode] = React.useState('');
  const [couponCode, setCouponCode] = React.useState('');
  const [family, setFamily] = React.useState(false);
  // Explicit renewal choice sent as autoRenew. An upgrade starts opted out:
  // only the member's explicit consent authorizes the future Plus renewal.
  const [autoRenew, setAutoRenew] = React.useState(false);
  const [quote, setQuote] = React.useState<MembershipPricePresentation | null>(null);
  const [quoteTermEnd, setQuoteTermEnd] = React.useState<string | null>(null);
  const [quoteError, setQuoteError] = React.useState<string | null>(null);
  const [quoting, setQuoting] = React.useState(false);
  const [terms, setTerms] = React.useState<MembershipTermsDocument | null>(null);
  const [termsError, setTermsError] = React.useState<string | null>(null);
  const [acceptedVersion, setAcceptedVersion] = React.useState<string | null>(null);
  const [paymentConfig, setPaymentConfig] = React.useState<MembershipPaymentConfig | null>(null);
  const [paymentPhase, setPaymentPhase] = React.useState<MembershipPaymentPhase>('unavailable');
  const [handoffBusy, setHandoffBusy] = React.useState(false);
  const [handoffError, setHandoffError] = React.useState<string | null>(null);
  const currentClerkUserId = React.useRef<string | null>(clerkSession?.userId ?? null);
  const currentClerkSession = React.useRef(clerkSession);
  currentClerkUserId.current = clerkSession?.userId ?? null;
  currentClerkSession.current = clerkSession;
  const quoteRequest = React.useRef(0);
  const refreshRequest = React.useRef(0);
  // True only while the secure checkout browser is presented. Any refresh
  // outside that window treats the browser as closed.
  const browserOpen = React.useRef(false);
  const handoffLock = React.useRef(false);
  const lastPhase = React.useRef<MembershipPaymentPhase>('unavailable');
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const dependencies = getClerkBluebirdProfileEffectDependencies({
    configuration,
    session: clerkSession,
    loadAttempt: attempt,
  });

  const refreshAuthoritativePaymentState = React.useCallback(async (input: {
    clerkUserId: string;
    attemptId?: string | null;
    cancelledByUser?: boolean;
  }): Promise<MembershipPaymentPhase | null> => {
    if (!configuration) return null;
    const requestId = refreshRequest.current + 1;
    refreshRequest.current = requestId;
    const browserClosed = input.cancelledByUser ?? !browserOpen.current;
    try {
      const api = createCheckoutApi(configuration, input.clerkUserId, currentClerkSession);
      const stored = await loadPersistedMembershipActivationAttempt(input.clerkUserId);
      const attemptId = input.attemptId ?? stored?.attemptId ?? null;
      if (!attemptId || !stored) {
        if (requestId !== refreshRequest.current) return null;
        // A confirmed attempt is cleared below; keep showing the confirmation.
        const next = lastPhase.current === 'confirmed' ? 'confirmed' : 'unavailable';
        lastPhase.current = next;
        setPaymentPhase(next);
        return next;
      }
      let attemptStatus = stored.status;
      let attemptReadFromServer = false;
      try {
        const remote = await api.authenticated.getMembershipActivationAttempt(attemptId);
        attemptStatus = remote.status;
        attemptReadFromServer = true;
        updateMembershipActivationAttemptStatus(input.clerkUserId, remote.status);
        await persistMembershipActivationAttempt({
          ...stored,
          status: remote.status,
        });
      } catch {
        // Keep the original attempt id; do not create a new payment attempt.
      }
      const membership = await api.authenticated.getMembership();
      if (requestId !== refreshRequest.current || currentClerkUserId.current !== input.clerkUserId) return null;
      setLoadState({ kind: 'ready', clerkUserId: input.clerkUserId, membership });
      const resolved = resolveMembershipHandoffPhase({
        snapshot: {
          isMember: membership.isMember,
          tier: membership.tier === 'base' || membership.tier === 'plus' ? membership.tier : null,
          status: membership.status ?? null,
          paymentStatus: membership.paymentStatus ?? null,
        },
        targetTier: stored.targetTier,
        operation: stored.operation,
        attemptStatus,
        cancelledByUser: browserClosed,
      });
      // Only Bluebird's own attempt record can show that no payment arrived
      // or that it definitively failed. A locally stored status never reopens
      // checkout.
      const phase = (resolved === 'canceled' || resolved === 'declined') && !attemptReadFromServer
        ? 'unknown'
        : resolved;
      if (phase === 'confirmed') {
        // The attempt is finished. Clearing it lets a confirmed Base member
        // start a later Plus upgrade, and refreshes the Membership tab.
        await clearPersistedMembershipActivationAttempt();
        if (lastPhase.current !== 'confirmed') notifyDashboardMembershipChanged();
      }
      lastPhase.current = phase;
      setPaymentPhase(phase);
      return phase;
    } catch {
      if (requestId !== refreshRequest.current) return null;
      lastPhase.current = 'unknown';
      setPaymentPhase('unknown');
      return 'unknown';
    }
  }, [configuration]);

  React.useEffect(() => {
    if (demoMode || authMode !== 'clerk') {
      setLoadState({ kind: 'unavailable', message: 'Membership checkout is available on your Bluebird account.' });
      return;
    }
    if (!clerkSession?.isLoaded) {
      setLoadState({ kind: 'loading' });
      return;
    }
    if (clerkSession.isSignedIn !== true || !clerkSession.userId || !configuration) {
      setLoadState({ kind: 'signed_out' });
      return;
    }
    const requestedClerkUserId = clerkSession.userId;
    const controller = new AbortController();
    setLoadState({ kind: 'loading' });
    setQuote(null);
    setQuoteError(null);
    setAcceptedVersion(null);
    void (async () => {
      try {
        const api = createCheckoutApi(configuration, requestedClerkUserId, currentClerkSession);
        const result = await loadClerkBluebirdMembership(api.authenticated, controller.signal);
        if (!isClerkBluebirdProfileResultCurrent({
          requestedClerkUserId,
          currentClerkUserId: currentClerkUserId.current,
          aborted: controller.signal.aborted,
        })) return;
        if (result.kind !== 'authenticated' || result.membershipState !== 'available' || !result.membership) {
          setLoadState({
            kind: 'unavailable',
            message: 'Membership status is not confirmed, so checkout is unavailable.',
          });
          return;
        }
        setLoadState({ kind: 'ready', clerkUserId: requestedClerkUserId, membership: result.membership });
        const hint = typeof params.activationAttemptId === 'string' ? params.activationAttemptId : null;
        // The checkout browser cannot be open while this screen mounts, so the
        // refresh uses browser-closed semantics.
        await refreshAuthoritativePaymentState({
          clerkUserId: requestedClerkUserId,
          attemptId: hint,
        });
      } catch (error) {
        if (controller.signal.aborted || currentClerkUserId.current !== requestedClerkUserId) return;
        setLoadState({ kind: 'unavailable', message: membershipCheckoutErrorMessage(error) });
      }
    })();
    return () => controller.abort();
  }, [authMode, demoMode, ...dependencies, params.activationAttemptId, params.resumed, refreshAuthoritativePaymentState]);

  React.useEffect(() => {
    if (loadState.kind !== 'ready') return;
    const onChange = (state: string) => {
      if (state !== 'active') return;
      void refreshAuthoritativePaymentState({ clerkUserId: loadState.clerkUserId });
    };
    const sub = AppState.addEventListener('change', onChange);
    return () => sub.remove();
  }, [loadState, refreshAuthoritativePaymentState]);

  const catalog = plansQuery.data ?? null;
  const membership = loadState.kind === 'ready' ? loadState.membership : null;
  const entry = membershipCheckoutEntry({
    membership: membership ? {
      isMember: membership.isMember,
      tier: membership.tier === 'base' || membership.tier === 'plus' ? membership.tier : null,
      status: membership.status ?? null,
    } : null,
    availability: catalog?.availability ?? null,
  });
  const mode = entry?.mode ?? null;
  const plans = React.useMemo(
    () => (catalog?.plans ?? []).filter((plan): plan is ProductionPlan & { tier: 'base' | 'plus' } =>
      plan.tier === 'base' || plan.tier === 'plus'),
    [catalog],
  );
  const familyAvailable = React.useMemo(() => {
    if (!catalog || mode !== 'purchase') return false;
    return membershipFamilyOptionAvailable(catalogTexts(catalog));
  }, [catalog, mode]);
  const selectedPlan = mode === 'upgrade'
    ? plans.find((plan) => plan.tier === 'plus') ?? null
    : plans.find((plan) => plan.tier === selectedTier) ?? null;
  const handoffReady = membershipMobileHandoffAllowed(paymentConfig)
    && !!terms
    && !!membershipTermsAcceptance(terms, acceptedVersion)
    && !!quote
    && !quote.incomplete
    && quote.finalAmountCents !== null
    && !!selectedPlan
    && !!mode
    && NEW_CHECKOUT_PHASES.has(paymentPhase);

  React.useEffect(() => {
    if (mode === 'upgrade') setSelectedTier('plus');
    setAutoRenew(mode === 'purchase');
  }, [mode]);

  React.useEffect(() => {
    setQuote(null);
    setQuoteTermEnd(null);
    setQuoteError(null);
    setAcceptedVersion(null);
    setPaymentConfig(null);
    setHandoffError(null);
  }, [selectedTier, inviteCode, couponCode, family, mode, loadState.kind === 'ready' ? loadState.clerkUserId : null]);

  const reviewPrice = async () => {
    if (loadState.kind !== 'ready' || !configuration || !mode || quoting) return;
    if (!selectedPlan) return;
    const requestedClerkUserId = loadState.clerkUserId;
    const requestId = quoteRequest.current + 1;
    quoteRequest.current = requestId;
    setQuoting(true);
    setQuote(null);
    setQuoteError(null);
    setAcceptedVersion(null);
    setHandoffError(null);
    try {
      const api = createCheckoutApi(configuration, requestedClerkUserId, currentClerkSession);
      const preview = mode === 'upgrade'
        ? await api.authenticated.previewMembershipUpgrade()
        : await api.authenticated.previewMembershipPricing({
            tier: selectedPlan.tier,
            inviteCode,
            couponCode,
            family: familyAvailable && family,
          });
      if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
      setQuote(presentMembershipPricePreview(preview));
      setQuoteTermEnd(membershipQuoteTermEnd({
        mode,
        preview,
        currentPeriodEnd: loadState.membership.currentPeriodEnd,
      }));
      try {
        const document = await fetchActiveMembershipTerms();
        if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
        setTerms(document);
        setTermsError(null);
      } catch (error) {
        if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
        setTerms(null);
        setTermsError(membershipCheckoutErrorMessage(error));
      }
      try {
        const config = await fetchMembershipPaymentConfig();
        if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
        setPaymentConfig(config);
        // Never clear a payment that may still be in progress: that would offer
        // a second checkout for the same membership.
        setPaymentPhase((phase) => {
          const next = NEW_CHECKOUT_PHASES.has(phase) ? 'unavailable' : phase;
          lastPhase.current = next;
          return next;
        });
      } catch {
        if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
        setPaymentConfig(null);
      }
    } catch (error) {
      if (quoteRequest.current !== requestId || currentClerkUserId.current !== requestedClerkUserId) return;
      setQuoteError(membershipCheckoutErrorMessage(error));
    } finally {
      if (quoteRequest.current === requestId) setQuoting(false);
    }
  };

  const continueToPayment = async () => {
    if (
      loadState.kind !== 'ready'
      || !configuration
      || !mode
      || !selectedPlan
      || !quote
      || quote.finalAmountCents === null
      || !terms
      || !membershipMobileHandoffAllowed(paymentConfig)
      || handoffBusy
      || handoffLock.current
      || !NEW_CHECKOUT_PHASES.has(paymentPhase)
    ) return;
    const acceptance = membershipTermsAcceptance(terms, acceptedVersion);
    if (!acceptance) return;
    // Synchronous lock: a second tap before re-render cannot create a second attempt.
    handoffLock.current = true;
    const requestedClerkUserId = loadState.clerkUserId;
    let attemptCreated = false;
    // A 2xx means the server may have created an attempt even if the app
    // could not read the response.
    let handoffHttpStatus: number | null = null;
    setHandoffBusy(true);
    setHandoffError(null);
    lastPhase.current = 'processing';
    setPaymentPhase('processing');
    try {
      const api = createCheckoutApi(configuration, requestedClerkUserId, currentClerkSession);
      const handoff = await api.authenticated.createMembershipMobileCheckoutHandoff({
        tier: selectedPlan.tier,
        inviteCode: mode === 'purchase' ? inviteCode || null : null,
        couponCode: mode === 'purchase' ? couponCode || null : null,
        family: mode === 'purchase' && familyAvailable && family,
        autoRenew,
        previewedFinalAmountCents: quote.finalAmountCents,
        previewedDiscountPercent: quote.discountPercent,
        tosAcceptance: acceptance,
      }, paymentConfig, {
        onResponseStatus: (status) => { handoffHttpStatus = status; },
      });
      if (currentClerkUserId.current !== requestedClerkUserId) return;
      attemptCreated = true;
      await persistMembershipActivationAttempt({
        clerkUserId: requestedClerkUserId,
        attemptId: handoff.activationAttemptId,
        targetTier: selectedPlan.tier,
        operation: mode,
        status: 'awaiting_payment',
        expiresAt: handoff.expiresAt,
      });
      lastPhase.current = 'awaiting_confirmation';
      setPaymentPhase('awaiting_confirmation');
      browserOpen.current = true;
      let opened: 'opened' | 'blocked';
      try {
        opened = await openMembershipMobileHandoffBrowser(handoff.handoffUrl);
      } finally {
        browserOpen.current = false;
      }
      if (opened === 'blocked') {
        setHandoffError('Bluebird couldn’t open the secure checkout browser.');
      }
      // Read the server state, then keep re-reading briefly while the payment
      // is still settling. This never creates a new attempt or charge.
      let phase = await refreshAuthoritativePaymentState({
        clerkUserId: requestedClerkUserId,
        attemptId: handoff.activationAttemptId,
        cancelledByUser: true,
      });
      for (const delay of RETURN_REFRESH_DELAYS_MS) {
        if (!phase || !PENDING_PAYMENT_PHASES.has(phase)) break;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
        if (!mounted.current || currentClerkUserId.current !== requestedClerkUserId) break;
        phase = await refreshAuthoritativePaymentState({
          clerkUserId: requestedClerkUserId,
          attemptId: handoff.activationAttemptId,
          cancelledByUser: true,
        });
      }
    } catch (error) {
      if (currentClerkUserId.current !== requestedClerkUserId) return;
      const unreadableAcceptedResponse = !attemptCreated && isSuccessfulHttpStatus(handoffHttpStatus);
      if (__DEV__) {
        const typed = error as { name?: string; code?: string; serverCode?: string | null; field?: string };
        // Status and codes only. The checkout URL and its fragment are never logged.
        console.warn('[membership-handoff] failed', {
          httpStatus: handoffHttpStatus,
          name: typed?.name ?? null,
          code: typed?.code ?? null,
          serverCode: typed?.serverCode ?? null,
          field: typed?.field ?? null,
        });
      }
      setHandoffError(unreadableAcceptedResponse
        ? MEMBERSHIP_HANDOFF_UNREADABLE_RESPONSE_MESSAGE
        : membershipMobileHandoffErrorMessage(error));
      if (membershipHandoffRequiresNewQuote(error)) {
        // HTTP 409 membership_price_changed: the old quote and consent no
        // longer apply.
        setQuote(null);
        setQuoteTermEnd(null);
        setAcceptedVersion(null);
      }
      // Without a created attempt no checkout page was opened, so starting
      // again cannot duplicate a payment. Otherwise keep the attempt blocked.
      const next = attemptCreated || unreadableAcceptedResponse ? 'unknown' : 'unavailable';
      lastPhase.current = next;
      setPaymentPhase(next);
    } finally {
      handoffLock.current = false;
      if (currentClerkUserId.current === requestedClerkUserId) setHandoffBusy(false);
    }
  };

  const accepted = terms !== null && acceptedVersion === terms.versionLabel.trim();
  const acceptance = terms ? membershipTermsAcceptance(terms, accepted ? terms.versionLabel : null) : null;
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const showPaymentPhase = paymentPhase !== 'unavailable' || !!paymentConfig;
  const termEndLabel = formatMembershipTermDate(quoteTermEnd);
  const renewalLocked = handoffBusy || !NEW_CHECKOUT_PHASES.has(paymentPhase);

  return (
    <ScrollView
      testID="membership-checkout"
      style={{ flex: 1, backgroundColor: colors.offWhite }}
      contentContainerStyle={[styles.content, { paddingBottom: bottom + 32 }]}
    >
      {loadState.kind === 'loading' || plansQuery.isLoading ? (
        <ActivityIndicator color={colors.primary} testID="membership-checkout-loading" />
      ) : null}
      {loadState.kind === 'signed_out' ? (
        <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-signed-out">
          Sign in to review membership plans.
        </Text>
      ) : null}
      {loadState.kind === 'unavailable' ? (
        <View>
          <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-unavailable">
            {loadState.message}
          </Text>
          <TouchableOpacity onPress={() => setAttempt((value) => value + 1)} testID="membership-checkout-retry">
            <Text style={[styles.link, { color: colors.primary }]}>Try again</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {plansQuery.isError ? (
        <TouchableOpacity onPress={() => void plansQuery.refetch()} testID="membership-checkout-plans-retry">
          <Text style={[styles.body, { color: colors.textOnSurface }]}>
            Membership plans couldn’t be loaded.
          </Text>
          <Text style={[styles.link, { color: colors.primary }]}>Try again</Text>
        </TouchableOpacity>
      ) : null}
      {loadState.kind === 'ready' && catalog && !entry ? (
        <View>
          <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-closed">
            {membershipCheckoutClosedMessage({
              membership: membership ? {
                isMember: membership.isMember,
                tier: membership.tier === 'base' || membership.tier === 'plus' ? membership.tier : null,
                status: membership.status ?? null,
              } : null,
              availability: catalog.availability,
            })}
          </Text>
          {membership?.status === 'pending_payment' || paymentPhase === 'awaiting_confirmation' ? (
            <MembershipPaymentCollection phase="awaiting_confirmation" paymentConfig={paymentConfig} />
          ) : null}
          {paymentPhase === 'confirmed' || paymentPhase === 'declined' || paymentPhase === 'unknown' || paymentPhase === 'reconciliation_required' ? (
            <MembershipPaymentCollection phase={paymentPhase} paymentConfig={paymentConfig} />
          ) : null}
          <TouchableOpacity
            testID="membership-checkout-refresh-status"
            onPress={() => void refreshAuthoritativePaymentState({ clerkUserId: loadState.clerkUserId })}
          >
            <Text style={[styles.link, { color: colors.primary }]}>Refresh payment status</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {loadState.kind === 'ready' && entry && catalog ? (
        <View style={styles.section}>
          <Text style={[styles.title, { color: colors.textOnSurface }]}>{entry.title}</Text>
          {mode === 'purchase' ? plans.map((plan) => (
            <TouchableOpacity
              key={plan.tier}
              testID={`membership-checkout-plan-${plan.tier}`}
              accessibilityRole="button"
              accessibilityState={{ selected: selectedTier === plan.tier }}
              onPress={() => setSelectedTier(plan.tier)}
              style={[
                styles.card,
                {
                  backgroundColor: colors.surface,
                  borderColor: selectedTier === plan.tier ? colors.primary : colors.border,
                },
              ]}
            >
              <Text style={[styles.planName, { color: colors.textOnSurface }]}>{plan.name}</Text>
              <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>
                {formatProductionPlanPrice(plan)}
              </Text>
              {plan.tagline ? (
                <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>{plan.tagline}</Text>
              ) : null}
            </TouchableOpacity>
          )) : selectedPlan ? (
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-checkout-upgrade-plan">
              <Text style={[styles.planName, { color: colors.textOnSurface }]}>{selectedPlan.name}</Text>
              <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>
                {formatProductionPlanPrice(selectedPlan)}
              </Text>
            </View>
          ) : (
            <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-plan-missing">
              Plus is not in the current plan catalog.
            </Text>
          )}
          {mode === 'purchase' ? (
            <View style={styles.section}>
              <TextInput
                testID="membership-checkout-invite"
                value={inviteCode}
                onChangeText={setInviteCode}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="Invite code"
                placeholderTextColor={colors.mutedForegroundLight}
                style={[styles.input, { color: colors.textOnSurface, borderColor: colors.border, backgroundColor: colors.surface }]}
              />
              <TextInput
                testID="membership-checkout-coupon"
                value={couponCode}
                onChangeText={setCouponCode}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder="Coupon code"
                placeholderTextColor={colors.mutedForegroundLight}
                style={[styles.input, { color: colors.textOnSurface, borderColor: colors.border, backgroundColor: colors.surface }]}
              />
              {familyAvailable ? (
                <View style={styles.familyRow}>
                  <Text style={[styles.body, { color: colors.textOnSurface }]}>Include family membership</Text>
                  <Switch
                    testID="membership-checkout-family"
                    value={family}
                    onValueChange={setFamily}
                    trackColor={{ true: colors.primary, false: colors.border }}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
          {mode ? (
            <View style={styles.section} testID="membership-checkout-renewal">
              <View style={styles.familyRow}>
                <Text style={[styles.body, { color: colors.textOnSurface, flex: 1 }]}>
                  {mode === 'upgrade' ? 'Renew as Plus at the end of this term' : 'Renew automatically'}
                </Text>
                <Switch
                  testID="membership-checkout-auto-renew"
                  value={autoRenew}
                  disabled={renewalLocked}
                  onValueChange={setAutoRenew}
                  trackColor={{ true: colors.primary, false: colors.border }}
                />
              </View>
              <Text style={[styles.body, { color: colors.mutedForegroundLight }]} testID="membership-checkout-renewal-copy">
                {mode === 'upgrade'
                  ? autoRenew
                    ? `Today you pay only the prorated upgrade amount. You also authorize Bluebird to charge for a new Plus year${termEndLabel ? ` on ${termEndLabel}` : ' when this term ends'}. You can cancel the scheduled renewal before then.`
                    : `Today you pay only the prorated upgrade amount. Plus won’t renew automatically${termEndLabel ? ` on ${termEndLabel}` : ' when this term ends'}.`
                  : autoRenew
                    ? 'Your membership renews each year at the price Bluebird confirms, until you cancel.'
                    : 'Your membership ends when this term ends and won’t renew automatically.'}
              </Text>
            </View>
          ) : null}
          <TouchableOpacity
            testID="membership-checkout-review"
            accessibilityRole="button"
            disabled={quoting || !selectedPlan}
            onPress={() => void reviewPrice()}
            style={[styles.review, { backgroundColor: colors.primary, opacity: quoting || !selectedPlan ? 0.5 : 1 }]}
          >
            <Text style={[styles.reviewText, { color: colors.primaryForeground }]}>
              {quoting ? 'Reviewing price…' : 'Review price'}
            </Text>
          </TouchableOpacity>
          {quoteError ? (
            <Text style={[styles.body, { color: colors.destructive }]} testID="membership-checkout-quote-error">
              {quoteError}
            </Text>
          ) : null}
          {quote ? (
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-checkout-summary">
              <Text style={[styles.planName, { color: colors.textOnSurface }]}>Order summary</Text>
              {quote.lines.map((line) => (
                <Text key={line.label} style={[styles.body, { color: colors.mutedForegroundLight }]} testID={`membership-checkout-line-${line.label.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
                  {line.label}: {line.value}
                </Text>
              ))}
              {termEndLabel ? (
                <Text style={[styles.body, { color: colors.mutedForegroundLight }]} testID="membership-checkout-line-term-ends">
                  {mode === 'upgrade' ? 'Current term ends' : 'Term ends'}: {termEndLabel}
                </Text>
              ) : null}
              <Text style={[styles.planName, { color: colors.textOnSurface }]} testID="membership-checkout-total">
                {quote.payableLabel
                  ? mode === 'upgrade' ? `Due today (prorated) ${quote.payableLabel}` : `Total ${quote.payableLabel}`
                  : 'Final amount unavailable'}
              </Text>
              {quote.warnings.map((warning) => (
                <Text key={warning} style={[styles.body, { color: colors.destructive }]} testID="membership-checkout-warning">
                  {warning}
                </Text>
              ))}
              {terms ? (
                <View testID="membership-checkout-terms">
                  <Text style={[styles.body, { color: colors.textOnSurface }]}>
                    Membership Terms {terms.versionLabel}
                  </Text>
                  <ScrollView style={styles.terms} nestedScrollEnabled testID="membership-checkout-terms-body">
                    <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>{terms.body}</Text>
                  </ScrollView>
                  <TouchableOpacity
                    testID="membership-checkout-accept-terms"
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: accepted }}
                    onPress={() => setAcceptedVersion(accepted ? null : terms.versionLabel.trim())}
                  >
                    <Text style={[styles.body, { color: colors.textOnSurface }]}>
                      {accepted ? 'Accepted' : 'Accept'} the current Membership Terms
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <Text style={[styles.body, { color: colors.destructive }]} testID="membership-checkout-terms-error">
                  {termsError ?? 'Loading Membership Terms…'}
                </Text>
              )}
              <Text style={[styles.body, { color: colors.mutedForegroundLight }]} testID="membership-checkout-acceptance-state">
                {acceptance ? 'Terms accepted for this quote.' : 'Accept the current terms before payment can be offered.'}
              </Text>
            </View>
          ) : null}
          {showPaymentPhase ? (
            <MembershipPaymentCollection phase={paymentPhase} paymentConfig={paymentConfig} />
          ) : (
            <MembershipPaymentCollection phase="unavailable" paymentConfig={paymentConfig} />
          )}
          {handoffError ? (
            <Text style={[styles.body, { color: colors.destructive }]} testID="membership-checkout-handoff-error">
              {handoffError}
            </Text>
          ) : null}
          {handoffReady ? (
            <TouchableOpacity
              testID="membership-checkout-continue-payment"
              accessibilityRole="button"
              disabled={handoffBusy}
              onPress={() => void continueToPayment()}
              style={[styles.review, { backgroundColor: colors.primary, opacity: handoffBusy ? 0.5 : 1 }]}
            >
              <Text style={[styles.reviewText, { color: colors.primaryForeground }]}>
                {handoffBusy ? 'Opening secure checkout…' : 'Continue to secure checkout'}
              </Text>
            </TouchableOpacity>
          ) : null}
          {loadState.kind === 'ready' ? (
            <TouchableOpacity
              testID="membership-checkout-refresh-status"
              onPress={() => void refreshAuthoritativePaymentState({ clerkUserId: loadState.clerkUserId })}
            >
              <Text style={[styles.link, { color: colors.primary }]}>Refresh payment status</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity onPress={() => router.back()} testID="membership-checkout-back">
            <Text style={[styles.link, { color: colors.primary }]}>Back</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </ScrollView>
  );
}

function isSuccessfulHttpStatus(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

function catalogTexts(catalog: ProductionMembershipPlanCatalog): string[] {
  return [
    ...catalog.features.map((feature) => feature.label),
    ...Object.values(catalog.cardFeatures).flat(),
    ...catalog.plans.flatMap((plan) => [plan.tagline, plan.name, plan.cadenceLabel]),
  ];
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 16 },
  section: { gap: 12 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 24 },
  planName: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  terms: { maxHeight: 180 },
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 6 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontFamily: 'Inter_400Regular', fontSize: 16 },
  familyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  review: { borderRadius: 14, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  reviewText: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  link: { fontFamily: 'Inter_600SemiBold', fontSize: 15, marginTop: 8 },
});
