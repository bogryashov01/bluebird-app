import React from 'react';
import {
  ActivityIndicator,
  AppState,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '@/context/AuthContext';
import { useColors } from '@/hooks/useColors';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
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
  membershipOrderSummaryLines,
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
/** Quotes refresh automatically; typed codes wait for a pause in typing. */
const QUOTE_CODE_DEBOUNCE_MS = 700;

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
  const { readableColumn } = useResponsiveLayout();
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
  const [termsOpen, setTermsOpen] = React.useState(false);
  const [showCodes, setShowCodes] = React.useState(false);
  const [quoteRefreshKey, setQuoteRefreshKey] = React.useState(0);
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
    // A purchase opens with a plan selected so its price shows at once.
    if (mode === 'purchase') setSelectedTier((tier) => tier ?? 'base');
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

  // A newer request supersedes an older one; responses for older inputs are
  // ignored through quoteRequest, so concurrent quotes never apply stale data.
  const reviewPrice = async () => {
    if (loadState.kind !== 'ready' || !configuration || !mode) return;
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

  // Quote automatically whenever a pricing input changes. Auto-renew does not
  // change the price, so it does not trigger a new quote. Only primitive
  // values are dependencies, so a render never starts another request.
  const reviewPriceRef = React.useRef(reviewPrice);
  reviewPriceRef.current = reviewPrice;
  const readyClerkUserId = loadState.kind === 'ready' ? loadState.clerkUserId : null;
  const quoteTier = selectedPlan?.tier ?? null;
  const lastQuotedCodes = React.useRef({ inviteCode, couponCode });
  React.useEffect(() => {
    if (!readyClerkUserId || !mode || !quoteTier || !configuration) return;
    const codesChanged = lastQuotedCodes.current.inviteCode !== inviteCode
      || lastQuotedCodes.current.couponCode !== couponCode;
    lastQuotedCodes.current = { inviteCode, couponCode };
    const timer = setTimeout(() => {
      void reviewPriceRef.current();
    }, codesChanged ? QUOTE_CODE_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [readyClerkUserId, mode, quoteTier, inviteCode, couponCode, family, quoteRefreshKey, configuration]);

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
        // Fetch the new price; the member must accept the terms again.
        setQuoteRefreshKey((key) => key + 1);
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
  const bottom = Platform.OS === 'web' ? 34 : insets.bottom;
  const termEndLabel = formatMembershipTermDate(quoteTermEnd);
  const renewalLocked = handoffBusy || !NEW_CHECKOUT_PHASES.has(paymentPhase);
  const ctaHint = handoffReady
    ? undefined
    : !quote
      ? 'Available once the price loads.'
      : !accepted
        ? 'Accept the Membership Terms to continue.'
        : 'Checkout isn’t available right now.';
  // Status that still needs the member's attention: pending, unresolved, or a
  // membership payment the server reports as pending.
  const paymentNeedsAttention = PENDING_PAYMENT_PHASES.has(paymentPhase)
    || paymentPhase === 'reconciliation_required'
    || membership?.status === 'pending_payment';
  const showPaymentStatus = paymentPhase !== 'unavailable'
    // The server's mobile gate is closed: say so instead of offering payment.
    || (!!paymentConfig && !membershipMobileHandoffAllowed(paymentConfig));
  const summaryLines = quote ? membershipOrderSummaryLines(quote) : [];
  const refreshStatus = loadState.kind === 'ready'
    ? () => void refreshAuthoritativePaymentState({ clerkUserId: loadState.clerkUserId })
    : null;
  const renewalCopy = mode === 'upgrade'
    ? autoRenew
      ? `You authorize Bluebird to charge for a new Plus year${termEndLabel ? ` on ${termEndLabel}` : ' when this term ends'}. Cancel the renewal anytime before then.`
      : `Plus won’t renew automatically${termEndLabel ? ` on ${termEndLabel}` : ' when this term ends'}.`
    : autoRenew
      ? 'Renews each year at the price Bluebird confirms, until you cancel.'
      : 'Ends with this term and won’t renew automatically.';

  return (
    <View style={{ flex: 1, backgroundColor: colors.offWhite }}>
      <ScrollView
        testID="membership-checkout"
        style={{ flex: 1 }}
        contentContainerStyle={[styles.content, readableColumn, { paddingBottom: bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
      >
        {loadState.kind === 'loading' || plansQuery.isLoading ? (
          <ActivityIndicator color={colors.primary} style={styles.loading} testID="membership-checkout-loading" />
        ) : null}
        {loadState.kind === 'signed_out' ? (
          <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-signed-out">
            Sign in to review membership plans.
          </Text>
        ) : null}
        {loadState.kind === 'unavailable' ? (
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-unavailable">
              {loadState.message}
            </Text>
            <TextLink label="Try again" onPress={() => setAttempt((value) => value + 1)} testID="membership-checkout-retry" />
          </View>
        ) : null}
        {plansQuery.isError ? (
          <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <Text style={[styles.body, { color: colors.textOnSurface }]}>Membership plans couldn’t be loaded.</Text>
            <TextLink label="Try again" onPress={() => void plansQuery.refetch()} testID="membership-checkout-plans-retry" />
          </View>
        ) : null}

        {loadState.kind === 'ready' && catalog && !entry ? (
          <View style={styles.section}>
            <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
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
            </View>
            {membership?.status === 'pending_payment' && paymentPhase === 'unavailable' ? (
              <MembershipPaymentCollection phase="awaiting_confirmation" paymentConfig={paymentConfig} />
            ) : null}
            {paymentPhase !== 'unavailable' ? (
              <MembershipPaymentCollection phase={paymentPhase} paymentConfig={paymentConfig} />
            ) : null}
            {paymentNeedsAttention && refreshStatus ? (
              <TextLink label="Refresh payment status" onPress={refreshStatus} testID="membership-checkout-refresh-status" />
            ) : null}
          </View>
        ) : null}

        {loadState.kind === 'ready' && entry && catalog ? (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.textOnSurface }]}>{entry.title}</Text>

            {mode === 'purchase' ? (
              <View style={styles.planRow} accessibilityRole="radiogroup">
                {plans.map((plan) => {
                  const selected = selectedTier === plan.tier;
                  return (
                    <TouchableOpacity
                      key={plan.tier}
                      testID={`membership-checkout-plan-${plan.tier}`}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, checked: selected, disabled: renewalLocked }}
                      accessibilityLabel={`${plan.name}, ${formatProductionPlanPrice(plan)}`}
                      disabled={renewalLocked}
                      onPress={() => setSelectedTier(plan.tier)}
                      style={[
                        styles.planOption,
                        {
                          backgroundColor: colors.surface,
                          borderColor: selected ? colors.primary : colors.border,
                        },
                      ]}
                    >
                      <Text style={[styles.planOptionName, { color: colors.textOnSurface }]}>{plan.name}</Text>
                      <Text style={[styles.caption, { color: colors.mutedForegroundLight }]} numberOfLines={1}>
                        {formatProductionPlanPrice(plan)}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}

            {selectedPlan ? (
              <View
                testID={mode === 'upgrade' ? 'membership-checkout-upgrade-plan' : 'membership-checkout-plan-summary'}
                style={[styles.hero, { backgroundColor: colors.backgroundMid }]}
              >
                <Text style={[styles.eyebrow, { color: colors.mutedOnBrand }]}>
                  {mode === 'upgrade' ? 'UPGRADE TO' : 'BLUEBIRD MEMBERSHIP'}
                </Text>
                <Text style={[styles.heroName, { color: colors.textOnBrand }]}>{selectedPlan.name}</Text>
                <Text style={[styles.heroPrice, { color: colors.textOnBrand }]}>{formatProductionPlanPrice(selectedPlan)}</Text>
                {selectedPlan.tagline ? (
                  <Text style={[styles.caption, { color: colors.mutedOnBrand }]}>{selectedPlan.tagline}</Text>
                ) : null}
                {termEndLabel ? (
                  <View style={[styles.heroFooter, { borderTopColor: colors.mutedOnBrand + '40' }]}>
                    <Text style={[styles.caption, { color: colors.mutedOnBrand }]}>
                      {mode === 'upgrade' ? 'Current term ends' : 'Valid until'}
                    </Text>
                    <Text style={[styles.heroDate, { color: colors.textOnBrand }]} testID="membership-checkout-line-term-ends">
                      {termEndLabel}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : mode === 'purchase' ? (
              <Text style={[styles.caption, { color: colors.mutedForegroundLight }]}>Choose a plan to continue.</Text>
            ) : (
              <Text style={[styles.body, { color: colors.textOnSurface }]} testID="membership-checkout-plan-missing">
                Plus is not in the current plan catalog.
              </Text>
            )}

            <View style={[styles.group, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              {mode ? (
                <View style={styles.toggleRow} testID="membership-checkout-renewal">
                  <View style={styles.toggleText}>
                    <Text style={[styles.rowTitle, { color: colors.textOnSurface }]}>
                      {mode === 'upgrade' ? 'Renew as Plus at the end of this term' : 'Renew automatically'}
                    </Text>
                    <Text style={[styles.caption, { color: colors.mutedForegroundLight }]} testID="membership-checkout-renewal-copy">
                      {renewalCopy}
                    </Text>
                  </View>
                  <Switch
                    testID="membership-checkout-auto-renew"
                    accessibilityLabel={mode === 'upgrade' ? 'Renew as Plus at the end of this term' : 'Renew automatically'}
                    value={autoRenew}
                    disabled={renewalLocked}
                    onValueChange={setAutoRenew}
                    trackColor={{ true: colors.primary, false: colors.border }}
                  />
                </View>
              ) : null}
              {familyAvailable ? (
                <View style={[styles.toggleRow, styles.rowDivider, { borderTopColor: colors.border }]}>
                  <View style={styles.toggleText}>
                    <Text style={[styles.rowTitle, { color: colors.textOnSurface }]}>Include family membership</Text>
                  </View>
                  <Switch
                    testID="membership-checkout-family"
                    accessibilityLabel="Include family membership"
                    value={family}
                    disabled={renewalLocked}
                    onValueChange={setFamily}
                    trackColor={{ true: colors.primary, false: colors.border }}
                  />
                </View>
              ) : null}
              {mode === 'purchase' ? (
                <View style={[styles.rowDivider, { borderTopColor: colors.border }]}>
                  {showCodes ? (
                    <View style={styles.codes}>
                      <TextInput
                        testID="membership-checkout-invite"
                        accessibilityLabel="Invite code"
                        value={inviteCode}
                        onChangeText={setInviteCode}
                        editable={!renewalLocked}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        returnKeyType="next"
                        placeholder="Invite code"
                        placeholderTextColor={colors.mutedForegroundLight}
                        style={[styles.input, { color: colors.textOnSurface, borderColor: colors.border, backgroundColor: colors.offWhite }]}
                      />
                      <TextInput
                        testID="membership-checkout-coupon"
                        accessibilityLabel="Coupon code"
                        value={couponCode}
                        onChangeText={setCouponCode}
                        editable={!renewalLocked}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        returnKeyType="done"
                        placeholder="Coupon code"
                        placeholderTextColor={colors.mutedForegroundLight}
                        style={[styles.input, { color: colors.textOnSurface, borderColor: colors.border, backgroundColor: colors.offWhite }]}
                      />
                    </View>
                  ) : (
                    <TextLink
                      label="Add invite or coupon code"
                      onPress={() => setShowCodes(true)}
                      testID="membership-checkout-show-codes"
                    />
                  )}
                </View>
              ) : null}
            </View>

            {selectedPlan && !quote ? (
              quoteError ? (
                <View style={[styles.card, styles.errorCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                  <Text style={[styles.caption, styles.flex, { color: colors.destructive }]} testID="membership-checkout-quote-error">
                    {quoteError}
                  </Text>
                  <TextLink
                    label="Retry"
                    onPress={() => setQuoteRefreshKey((key) => key + 1)}
                    disabled={quoting}
                    testID="membership-checkout-quote-retry"
                  />
                </View>
              ) : (
                <View
                  style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
                  testID="membership-checkout-quote-loading"
                  accessible
                  accessibilityLabel="Loading price"
                  accessibilityState={{ busy: true }}
                >
                  <View style={styles.summaryRow}>
                    <View style={[styles.skeleton, { width: '40%', backgroundColor: colors.muted }]} />
                    <View style={[styles.skeleton, { width: '22%', backgroundColor: colors.muted }]} />
                  </View>
                  <View style={[styles.totalRow, styles.rowDivider, { borderTopColor: colors.border }]}>
                    <View style={[styles.skeleton, { width: '30%', backgroundColor: colors.muted }]} />
                    <View style={[styles.skeleton, styles.skeletonTotal, { backgroundColor: colors.muted }]} />
                  </View>
                </View>
              )
            ) : null}

            {quote ? (
              <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]} testID="membership-checkout-summary">
                {summaryLines.map((line) => (
                  <View key={line.label} style={styles.summaryRow} testID={`membership-checkout-line-${line.label.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
                    <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>{line.label}</Text>
                    <Text style={[styles.body, { color: colors.textOnSurface }]}>{line.value}</Text>
                  </View>
                ))}
                <View style={[styles.totalRow, summaryLines.length > 0 ? [styles.rowDivider, { borderTopColor: colors.border }] : null]}>
                  <Text style={[styles.rowTitle, { color: colors.textOnSurface }]}>
                    {mode === 'upgrade' ? 'Due today (prorated)' : 'Due today'}
                  </Text>
                  <Text
                    style={[styles.total, { color: colors.textOnSurface }]}
                    testID="membership-checkout-total"
                    accessibilityLabel={quote.payableLabel ? `Due today ${quote.payableLabel}` : 'Final amount unavailable'}
                  >
                    {quote.payableLabel ?? 'Unavailable'}
                  </Text>
                </View>
                {quote.warnings.map((warning) => (
                  <Text key={warning} style={[styles.caption, { color: colors.destructive }]} testID="membership-checkout-warning">
                    {warning}
                  </Text>
                ))}
              </View>
            ) : null}

            {termsError && !terms ? (
              <View style={styles.errorRow}>
                <Text style={[styles.caption, styles.flex, { color: colors.destructive }]} testID="membership-checkout-terms-error">
                  {termsError}
                </Text>
                <TextLink
                  label="Retry"
                  onPress={() => setQuoteRefreshKey((key) => key + 1)}
                  disabled={quoting}
                  testID="membership-checkout-terms-retry"
                />
              </View>
            ) : null}
            {selectedPlan ? (
                <View style={styles.termsRow} testID="membership-checkout-terms">
                  <TouchableOpacity
                    testID="membership-checkout-accept-terms"
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: accepted, disabled: !terms || !quote }}
                    accessibilityLabel={terms ? `I agree to the Membership Terms ${terms.versionLabel}` : 'I agree to the Membership Terms'}
                    accessibilityHint={!terms || !quote ? 'Available once the price and terms load.' : undefined}
                    hitSlop={8}
                    disabled={!terms || !quote}
                    // Consent is tied to the terms version shown with this quote.
                    onPress={() => {
                      if (!terms || !quote) return;
                      setAcceptedVersion(accepted ? null : terms.versionLabel.trim());
                    }}
                    style={[
                      styles.checkbox,
                      {
                        borderColor: accepted ? colors.primary : colors.mutedForegroundLight,
                        backgroundColor: accepted ? colors.primary : 'transparent',
                        opacity: !terms || !quote ? 0.5 : 1,
                      },
                    ]}
                  >
                    {accepted ? <Text style={[styles.checkmark, { color: colors.primaryForeground }]}>✓</Text> : null}
                  </TouchableOpacity>
                  <Text style={[styles.termsText, { color: colors.textOnSurface }]}>
                    I agree to the{' '}
                    <Text
                      accessibilityRole="link"
                      testID="membership-checkout-open-terms"
                      onPress={terms ? () => setTermsOpen(true) : undefined}
                      style={[styles.inlineLink, { color: colors.primary }]}
                    >
                      Membership Terms
                    </Text>
                    {terms ? ` (${terms.versionLabel})` : ''}
                  </Text>
                </View>
            ) : null}

            {showPaymentStatus ? (
              <MembershipPaymentCollection phase={paymentPhase} paymentConfig={paymentConfig} />
            ) : null}
            {handoffError ? (
              <Text style={[styles.caption, { color: colors.destructive }]} testID="membership-checkout-handoff-error">
                {handoffError}
              </Text>
            ) : null}

            {mode ? (
              <View style={styles.ctaBlock}>
                <PrimaryAction
                  label={handoffBusy ? 'Opening secure checkout…' : 'Continue to payment'}
                  onPress={() => void continueToPayment()}
                  // Every existing handoff condition still applies (quote,
                  // terms consent, payment-config gate, payment phase).
                  disabled={!handoffReady || handoffBusy}
                  busy={handoffBusy}
                  accessibilityHint={ctaHint}
                  testID="membership-checkout-continue-payment"
                />
                <View style={styles.secureRow} testID="membership-checkout-secure-note">
                  <LockGlyph color={colors.mutedForegroundLight} />
                  <Text style={[styles.secureText, { color: colors.mutedForegroundLight }]}>
                    Secure payment on bluebirdjets.com
                  </Text>
                </View>
              </View>
            ) : null}

            {paymentNeedsAttention && refreshStatus ? (
              <TextLink label="Refresh payment status" onPress={refreshStatus} testID="membership-checkout-refresh-status" />
            ) : null}
          </View>
        ) : null}
      </ScrollView>

      <Modal
        visible={termsOpen && !!terms}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setTermsOpen(false)}
      >
        <View style={[styles.sheet, { backgroundColor: colors.offWhite, paddingBottom: bottom + 16 }]} testID="membership-checkout-terms-sheet">
          <View style={[styles.sheetHeader, { borderBottomColor: colors.border }]}>
            <View style={styles.toggleText}>
              <Text accessibilityRole="header" style={[styles.rowTitle, { color: colors.textOnSurface }]}>Membership Terms</Text>
              {terms ? (
                <Text style={[styles.caption, { color: colors.mutedForegroundLight }]}>Version {terms.versionLabel}</Text>
              ) : null}
            </View>
            <TextLink label="Done" onPress={() => setTermsOpen(false)} testID="membership-checkout-close-terms" />
          </View>
          <ScrollView contentContainerStyle={styles.sheetBody} testID="membership-checkout-terms-body">
            <Text style={[styles.body, { color: colors.textOnSurface }]}>{terms?.body ?? ''}</Text>
          </ScrollView>
        </View>
      </Modal>
    </View>
  );

}

function TextLink({ label, onPress, testID, disabled = false }: {
  label: string;
  onPress: () => void;
  testID: string;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      testID={testID}
      style={[styles.textLink, { opacity: disabled ? 0.5 : 1 }]}
    >
      <Text style={[styles.link, { color: colors.primary }]}>{label}</Text>
    </TouchableOpacity>
  );
}

function PrimaryAction({ label, onPress, disabled, busy, testID, accessibilityHint }: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  busy: boolean;
  testID: string;
  accessibilityHint?: string;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      accessibilityHint={accessibilityHint}
      disabled={disabled}
      onPress={onPress}
      style={[styles.primary, { backgroundColor: colors.primary, opacity: disabled ? 0.5 : 1 }]}
    >
      {busy ? <ActivityIndicator color={colors.primaryForeground} style={styles.primarySpinner} /> : null}
      <Text style={[styles.primaryText, { color: colors.primaryForeground }]}>{label}</Text>
    </TouchableOpacity>
  );
}

/** A small padlock drawn with views, so the screen needs no icon font. */
function LockGlyph({ color }: { color: string }) {
  return (
    <View accessible={false} style={styles.lock}>
      <View style={[styles.lockShackle, { borderColor: color }]} />
      <View style={[styles.lockBody, { backgroundColor: color }]} />
    </View>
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
  content: { paddingHorizontal: 20, paddingTop: 20, gap: 16 },
  section: { gap: 16 },
  loading: { marginTop: 24 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 26, lineHeight: 32 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 21 },
  caption: { fontFamily: 'Inter_400Regular', fontSize: 13, lineHeight: 18 },
  rowTitle: { fontFamily: 'Inter_600SemiBold', fontSize: 15, lineHeight: 20 },
  card: { borderWidth: 1, borderRadius: 18, padding: 16, gap: 10 },
  planRow: { flexDirection: 'row', gap: 12 },
  planOption: { flex: 1, borderWidth: 2, borderRadius: 16, paddingVertical: 14, paddingHorizontal: 14, gap: 4, minHeight: 64 },
  planOptionName: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  hero: { borderRadius: 22, padding: 22, gap: 6 },
  eyebrow: { fontFamily: 'Inter_600SemiBold', fontSize: 11, letterSpacing: 1.6 },
  heroName: { fontFamily: 'Inter_700Bold', fontSize: 28, lineHeight: 34 },
  heroPrice: { fontFamily: 'Inter_600SemiBold', fontSize: 18, lineHeight: 24 },
  heroFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, marginTop: 12, paddingTop: 12 },
  heroDate: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },
  group: { borderWidth: 1, borderRadius: 18, paddingHorizontal: 16 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 },
  toggleText: { flex: 1, gap: 2 },
  rowDivider: { borderTopWidth: StyleSheet.hairlineWidth },
  codes: { gap: 10, paddingVertical: 14 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontFamily: 'Inter_400Regular', fontSize: 16, minHeight: 48 },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, paddingTop: 12 },
  total: { fontFamily: 'Inter_700Bold', fontSize: 28, lineHeight: 34, flexShrink: 1, textAlign: 'right' },
  termsRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4 },
  checkbox: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  checkmark: { fontFamily: 'Inter_700Bold', fontSize: 14, lineHeight: 16 },
  termsText: { flex: 1, fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  inlineLink: { fontFamily: 'Inter_600SemiBold', textDecorationLine: 'underline' },
  ctaBlock: { gap: 10 },
  primary: { borderRadius: 16, minHeight: 54, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  primarySpinner: { marginRight: 2 },
  primaryText: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  secureRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  secureText: { fontFamily: 'Inter_500Medium', fontSize: 12 },
  lock: { width: 10, height: 12, alignItems: 'center' },
  lockShackle: { width: 7, height: 6, borderWidth: 1.5, borderBottomWidth: 0, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  lockBody: { width: 10, height: 6, borderRadius: 1.5 },
  textLink: { alignSelf: 'flex-start', paddingVertical: 6, minHeight: 32, justifyContent: 'center' },
  link: { fontFamily: 'Inter_600SemiBold', fontSize: 15 },
  flex: { flex: 1 },
  errorCard: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 4 },
  skeleton: { height: 14, borderRadius: 7 },
  skeletonTotal: { width: '36%', height: 28, borderRadius: 10 },
  sheet: { flex: 1 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetBody: { padding: 20 },
});
