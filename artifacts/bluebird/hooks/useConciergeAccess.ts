import { useAuth } from '@/context/AuthContext';
import { useMemberFeatureAccess } from '@/context/MembershipEntitlementContext';
import { isAiConciergeIntegrationEnabled } from '@/lib/aiConcierge';
import {
  conciergeEntryVisible,
  presentConciergeAccess,
  type ConciergeAccess,
} from '@/lib/aiConciergePresentation';
import { useClerkAuthSnapshot } from '@/lib/dormantClerkIntegration';

/**
 * Concierge access from the shared Membership Entitlement context and the
 * Clerk session. Used by the screen, its header, and its entry points so
 * they always agree.
 */
export function useConciergeAccess(): { access: ConciergeAccess; entryVisible: boolean } {
  const { authMode, demoMode } = useAuth();
  const session = useClerkAuthSnapshot();
  const memberAccess = useMemberFeatureAccess();
  const integrationEnabled = isAiConciergeIntegrationEnabled();
  return {
    access: presentConciergeAccess({
      authMode,
      demoMode,
      integrationEnabled,
      sessionLoaded: session?.isLoaded === true,
      signedIn: session?.isLoaded === true && session.isSignedIn === true,
      memberAccess,
    }),
    entryVisible: conciergeEntryVisible({ demoMode, integrationEnabled, memberAccess }),
  };
}
