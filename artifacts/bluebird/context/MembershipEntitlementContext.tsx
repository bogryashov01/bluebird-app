import React from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/context/AuthContext';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';
import { getMainBluebirdApiConfigurationOrNull } from '@/lib/mainBluebirdApiConfig';
import {
  loadDashboardProductionMembership,
  readFreshDashboardMembership,
  rememberDashboardMembership,
  subscribeDashboardMembershipChanged,
} from '@/lib/membershipDashboardRead';
import {
  classifyMembershipEntitlement,
  type MembershipEntitlementState,
} from '@/lib/membershipEntitlement';

interface MembershipEntitlementValue {
  state: MembershipEntitlementState;
  /** Clerk user the state belongs to; screens ignore a state for another account. */
  clerkUserId: string | null;
  refresh: () => void;
}

const LOADING: MembershipEntitlementState = { kind: 'loading' };
const ENTITLEMENT_REFRESH_MS = 5 * 60 * 1000;

const MembershipEntitlementContext = React.createContext<MembershipEntitlementValue>({
  state: LOADING,
  clerkUserId: null,
  refresh: () => {},
});

/**
 * Single source of membership entitlement for Clerk screens. Reads
 * GET /api/membership through the shared dashboard reader and cache, so the
 * Membership tab and this provider do not request it twice. Refreshes on
 * sign-in, account switch, return to foreground, and membership changes.
 */
export function MembershipEntitlementProvider({ children }: { children: React.ReactNode }) {
  const { authMode, demoMode } = useAuth();
  const session = useClerkAuthSnapshot();
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  // Built once: the resolver returns a new object on every call.
  const configuration = React.useMemo(() => getMainBluebirdApiConfigurationOrNull(), []);
  const userId = authMode === 'clerk' && !demoMode && session?.isLoaded === true && session.isSignedIn === true
    ? session.userId ?? null
    : null;
  const [entry, setEntry] = React.useState<{ userId: string; state: MembershipEntitlementState } | null>(null);
  const [revision, setRevision] = React.useState(0);

  React.useEffect(() => subscribeDashboardMembershipChanged(() => setRevision((value) => value + 1)), []);

  React.useEffect(() => {
    if (!userId) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') setRevision((value) => value + 1);
    });
    // A membership can expire while the app stays open.
    const timer = setInterval(() => setRevision((value) => value + 1), ENTITLEMENT_REFRESH_MS);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [userId]);

  React.useEffect(() => {
    if (!userId || !configuration) return;
    const fresh = revision === 0
      ? readFreshDashboardMembership({
          environment: configuration.environment,
          apiBaseUrl: configuration.apiBaseUrl,
          clerkUserId: userId,
        })
      : null;
    if (fresh) {
      setEntry({ userId, state: classifyMembershipEntitlement(fresh) });
      return;
    }
    const controller = new AbortController();
    void loadDashboardProductionMembership({
      signal: controller.signal,
      configuration,
      getAccessToken: async () => {
        const active = sessionRef.current;
        if (!active || active.isLoaded !== true || active.isSignedIn !== true || active.userId !== userId) return null;
        return active.getToken();
      },
    }).then((loaded) => {
      if (controller.signal.aborted || sessionRef.current?.userId !== userId) return;
      if (loaded.kind === 'cancelled') return;
      if (loaded.kind === 'loaded') {
        rememberDashboardMembership({
          environment: configuration.environment,
          apiBaseUrl: configuration.apiBaseUrl,
          clerkUserId: userId,
          membership: loaded.membership,
        });
        setEntry({ userId, state: classifyMembershipEntitlement(loaded.membership) });
        return;
      }
      // A failed read never keeps or grants member access.
      setEntry({ userId, state: { kind: 'error' } });
    });
    return () => controller.abort();
  }, [userId, configuration, revision]);

  const value = React.useMemo<MembershipEntitlementValue>(() => ({
    state: !userId ? LOADING : entry?.userId === userId ? entry.state : LOADING,
    clerkUserId: userId,
    refresh: () => setRevision((current) => current + 1),
  }), [entry, userId]);

  return (
    <MembershipEntitlementContext.Provider value={value}>
      {children}
    </MembershipEntitlementContext.Provider>
  );
}

export function useMembershipEntitlement(): MembershipEntitlementValue {
  return React.useContext(MembershipEntitlementContext);
}

/**
 * Gate for member-only features. Demo and legacy modes keep their existing
 * behavior. In Clerk mode only an active membership opens the feature.
 */
export function useMemberFeatureAccess(): 'allowed' | 'loading' | 'membership_required' | 'error' {
  const { authMode, demoMode } = useAuth();
  const { state } = useMembershipEntitlement();
  if (authMode !== 'clerk' || demoMode) return 'allowed';
  if (state.kind === 'active') return 'allowed';
  if (state.kind === 'loading') return 'loading';
  if (state.kind === 'error') return 'error';
  return 'membership_required';
}
