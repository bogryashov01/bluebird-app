/**
 * Effective membership entitlement for the signed-in Clerk account.
 *
 * The source is GET /api/membership, which reports the effective status
 * (for example `expired` once the paid period ends, even while the stored
 * status is still `active`). GET /api/me's isMember / memberTier is a stored
 * projection and never grants member privileges on its own.
 */
export type MembershipEntitlementState =
  | { kind: 'loading' }
  | { kind: 'non_member' }
  | { kind: 'inactive'; reason: 'expired' | 'canceled' | 'lapsed' }
  | { kind: 'active'; tier: 'base' | 'plus' }
  | { kind: 'pending_payment' }
  | { kind: 'error' };

export interface MembershipEntitlementSnapshot {
  isMember: boolean;
  tier: 'base' | 'plus' | null;
  status: 'active' | 'canceled' | 'expired' | 'pending_payment' | null;
  /** The past tier of a membership that is no longer active, when the API reports it. */
  formerTier?: 'base' | 'plus' | null;
}

export function classifyMembershipEntitlement(
  membership: MembershipEntitlementSnapshot | null,
): MembershipEntitlementState {
  if (!membership) return { kind: 'error' };
  if (membership.status === 'pending_payment') return { kind: 'pending_payment' };
  if (membership.isMember === true) {
    if (membership.status === 'expired') return { kind: 'inactive', reason: 'expired' };
    if (membership.status === 'canceled') return { kind: 'inactive', reason: 'canceled' };
    // An auto-renew opt-out (cancelAtPeriodEnd) stays active until the server
    // reports the paid period has ended.
    if (membership.tier === 'base' || membership.tier === 'plus') {
      return { kind: 'active', tier: membership.tier };
    }
    return { kind: 'error' };
  }
  if (membership.status === 'expired') return { kind: 'inactive', reason: 'expired' };
  if (membership.status === 'canceled') return { kind: 'inactive', reason: 'canceled' };
  if (membership.status === 'active') return { kind: 'error' };
  if (membership.formerTier === 'base' || membership.formerTier === 'plus') {
    return { kind: 'inactive', reason: 'lapsed' };
  }
  return { kind: 'non_member' };
}

/** Member-only actions (queues, Skip the Line, connections, messages). */
export function membershipGrantsMemberAccess(state: MembershipEntitlementState): boolean {
  return state.kind === 'active';
}

/**
 * True once the account is known to lack member access. Loading and API
 * errors are neither: they never grant access and never show the account as
 * a new non-member.
 */
export function membershipConfirmedInactive(state: MembershipEntitlementState): boolean {
  return state.kind === 'non_member' || state.kind === 'inactive' || state.kind === 'pending_payment';
}

export const MEMBERSHIP_REQUIRED_MESSAGE = 'An active Bluebird membership is required to access this feature.';
export const VIEW_MEMBERSHIP_PLANS = 'View Membership Plans';
