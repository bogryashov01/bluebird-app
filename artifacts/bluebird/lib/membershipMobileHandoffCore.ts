import {
  interpretMembershipActivation,
  membershipPaymentPhaseCopy,
  type MembershipActivationAttemptStatus,
  type MembershipActivationSnapshot,
  type MembershipPaymentPhase,
} from './membershipActivation';
import {
  isMembershipMobileCheckoutEnabled,
  type MembershipPaymentConfig,
  type MembershipTermsAcceptance,
} from './membershipCheckout';

export const MEMBERSHIP_MOBILE_CHECKOUT_HANDOFF_PATH = '/membership/mobile-checkout/handoff';
export const MEMBERSHIP_ACTIVATION_ATTEMPT_BY_ID_PATH = '/membership/activation-attempt';

export const MEMBERSHIP_MOBILE_CHECKOUT_PATH = '/mobile-checkout';
export const MEMBERSHIP_MOBILE_CHECKOUT_RETURN_PATH = '/mobile-checkout/return';
export const MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST = 'bluebirdjets.com';

export const MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class MembershipMobileHandoffUnavailableError extends Error {
  readonly code = 'membership_mobile_handoff_unavailable';

  constructor(message = 'Mobile membership checkout is not available right now.') {
    super(message);
    this.name = 'MembershipMobileHandoffUnavailableError';
  }
}

export class MembershipMobileHandoffUrlError extends Error {
  readonly code = 'membership_mobile_handoff_url_invalid';

  constructor() {
    super('Bluebird returned an invalid checkout address.');
    this.name = 'MembershipMobileHandoffUrlError';
  }
}

export type MembershipMobileHandoffTier = 'base' | 'plus';

export interface MembershipMobileHandoffInput {
  tier: MembershipMobileHandoffTier;
  inviteCode?: string | null;
  couponCode?: string | null;
  family?: boolean;
  autoRenew?: boolean;
  previewedFinalAmountCents: number;
  previewedDiscountPercent?: number | null;
  tosAcceptance: MembershipTermsAcceptance;
}

export interface MembershipMobileHandoffResponse {
  handoffUrl: string;
  activationAttemptId: string;
  expiresAt: string;
}

/** Backend gate only. Local card tokenization remains separately disabled. */
export function membershipMobileHandoffAllowed(
  config: MembershipPaymentConfig | null | undefined,
): boolean {
  return isMembershipMobileCheckoutEnabled(config);
}

export function buildMembershipMobileHandoffBody(data: MembershipMobileHandoffInput): {
  tier: MembershipMobileHandoffTier;
  inviteCode: string | null;
  couponCode: string | null;
  family: boolean;
  autoRenew?: boolean;
  previewedFinalAmountCents: number;
  previewedDiscountPercent: number;
  tosAcceptance: MembershipTermsAcceptance;
} {
  if (!data || (data.tier !== 'base' && data.tier !== 'plus')) {
    throw new TypeError('membershipMobileHandoff.tier');
  }
  if (data.tosAcceptance?.accepted !== true || typeof data.tosAcceptance.version !== 'string') {
    throw new TypeError('membershipMobileHandoff.tosAcceptance');
  }
  const version = data.tosAcceptance.version.trim();
  if (!version) throw new TypeError('membershipMobileHandoff.tosAcceptance.version');
  if (
    typeof data.previewedFinalAmountCents !== 'number' ||
    !Number.isSafeInteger(data.previewedFinalAmountCents) ||
    data.previewedFinalAmountCents < 0
  ) {
    throw new TypeError('membershipMobileHandoff.previewedFinalAmountCents');
  }
  let inviteCode: string | null = null;
  const invite = data.inviteCode?.trim().toUpperCase();
  if (invite) {
    if (!/^BB-[A-Z0-9][A-Z0-9-]{1,31}$/.test(invite)) {
      throw new TypeError('membershipMobileHandoff.inviteCode');
    }
    inviteCode = invite;
  }
  let couponCode: string | null = null;
  const coupon = data.couponCode?.trim();
  if (coupon) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(coupon)) {
      throw new TypeError('membershipMobileHandoff.couponCode');
    }
    couponCode = coupon;
  }
  const discount = data.previewedDiscountPercent;
  let previewedDiscountPercent = 0;
  if (discount !== undefined && discount !== null) {
    if (typeof discount !== 'number' || !Number.isSafeInteger(discount) || discount < 0 || discount > 100) {
      throw new TypeError('membershipMobileHandoff.previewedDiscountPercent');
    }
    previewedDiscountPercent = discount;
  }
  return {
    tier: data.tier,
    inviteCode,
    couponCode,
    family: data.family === true,
    // Sent only as the member's explicit choice. For an upgrade, only true
    // authorizes the future Plus renewal; omitted or false opts out.
    ...(typeof data.autoRenew === 'boolean' ? { autoRenew: data.autoRenew } : {}),
    previewedFinalAmountCents: data.previewedFinalAmountCents,
    previewedDiscountPercent,
    tosAcceptance: { accepted: true, version },
  };
}

/**
 * Accepts only HTTPS Bluebird Production checkout URLs. Hash fragments are
 * preserved for the system browser and must never be logged.
 */
export function isValidMembershipHandoffUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.hostname !== MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST) return false;
  // Production returns https://bluebirdjets.com/mobile-checkout#handoff=CODE,
  // so the exact /mobile-checkout path is valid, as are paths below it.
  // Prefix lookalikes such as /mobile-checkout-x are not.
  if (url.pathname !== MEMBERSHIP_MOBILE_CHECKOUT_PATH && !url.pathname.startsWith(`${MEMBERSHIP_MOBILE_CHECKOUT_PATH}/`)) {
    return false;
  }
  return true;
}

export function parseMembershipMobileHandoffResponse(value: unknown): MembershipMobileHandoffResponse {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('membershipMobileHandoff');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.handoffUrl !== 'string' || !isValidMembershipHandoffUrl(record.handoffUrl)) {
    throw new MembershipMobileHandoffUrlError();
  }
  if (
    typeof record.activationAttemptId !== 'string'
    || !MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID.test(record.activationAttemptId)
  ) {
    throw new TypeError('membershipMobileHandoff.activationAttemptId');
  }
  if (typeof record.expiresAt !== 'string' || !record.expiresAt.trim()) {
    throw new TypeError('membershipMobileHandoff.expiresAt');
  }
  const expiresAt = new Date(record.expiresAt);
  if (Number.isNaN(expiresAt.getTime())) {
    throw new TypeError('membershipMobileHandoff.expiresAt');
  }
  return {
    handoffUrl: record.handoffUrl,
    activationAttemptId: record.activationAttemptId.toLowerCase(),
    expiresAt: record.expiresAt.trim(),
  };
}

export function parseMembershipMobileCheckoutReturnUrl(value: string): {
  activationAttemptId: string | null;
} {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { activationAttemptId: null };
  }
  const isHttpsReturn = url.protocol === 'https:'
    && url.hostname === MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST
    && url.pathname === MEMBERSHIP_MOBILE_CHECKOUT_RETURN_PATH;
  const isSchemeReturn = url.protocol === 'bluebird:'
    && (url.hostname === 'mobile-checkout' || url.pathname.includes('mobile-checkout/return'));
  if (!isHttpsReturn && !isSchemeReturn) return { activationAttemptId: null };
  const raw = url.searchParams.get('activationAttemptId');
  if (!raw || !MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID.test(raw)) return { activationAttemptId: null };
  return { activationAttemptId: raw.toLowerCase() };
}

export function membershipMobileCheckoutAssociatedDomainRequirement(): {
  associatedDomain: string;
  aasaPath: string;
  returnPath: string;
  currentAppConfigIncludesDomain: boolean;
} {
  return {
    associatedDomain: `applinks:${MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST}`,
    aasaPath: `https://${MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST}/.well-known/apple-app-site-association`,
    returnPath: MEMBERSHIP_MOBILE_CHECKOUT_RETURN_PATH,
    // Updated in app.json for Build 25; runtime verification of AASA is separate.
    currentAppConfigIncludesDomain: true,
  };
}

export function resolveMembershipHandoffPhase(input: {
  snapshot: MembershipActivationSnapshot;
  targetTier: MembershipMobileHandoffTier;
  operation: 'purchase' | 'upgrade';
  attemptStatus: MembershipActivationAttemptStatus | null;
  cancelledByUser?: boolean;
}): MembershipPaymentPhase {
  if (input.cancelledByUser === true) {
    const confirmed = interpretMembershipActivation({
      snapshot: input.snapshot,
      targetTier: input.targetTier,
      operation: input.operation,
      attemptStatus: input.attemptStatus,
    });
    if (confirmed === 'confirmed') return 'confirmed';
    if (confirmed === 'declined' || confirmed === 'reconciliation_required') return confirmed;
    // Only an attempt the server still reports as `created` shows that no
    // payment was submitted. awaiting_payment is not a guaranteed
    // pre-submission state (Task #1901), so it, and any other unresolved
    // status, stays 'unknown': the attempt is kept and refreshed, and a new
    // payment is not offered.
    if (
      input.attemptStatus === 'created' &&
      input.snapshot.status !== 'pending_payment' &&
      input.snapshot.paymentStatus !== 'pending'
    ) return 'canceled';
    return 'unknown';
  }
  return interpretMembershipActivation({
    snapshot: input.snapshot,
    targetTier: input.targetTier,
    operation: input.operation,
    attemptStatus: input.attemptStatus,
  });
}

export function membershipMobileHandoffPhaseCopy(
  phase: MembershipPaymentPhase,
): { title: string; body: string } {
  if (phase === 'unavailable') {
    return {
      title: 'Payment',
      body: 'Mobile checkout isn’t available right now. No payment will be submitted.',
    };
  }
  return membershipPaymentPhaseCopy(phase);
}

/** The handoff was refused before an attempt was bound; review the price again. */
export function membershipHandoffRequiresNewQuote(error: unknown): boolean {
  return (error as { serverCode?: string | null })?.serverCode === 'membership_price_changed';
}

/**
 * Shown when the handoff returned 2xx but its body could not be read. The
 * server may have created an activation attempt, so checkout is not restarted.
 */
export const MEMBERSHIP_HANDOFF_UNREADABLE_RESPONSE_MESSAGE =
  'Bluebird may have started your checkout, but the app couldn’t read the response. No card details were collected. Please don’t start a new checkout; contact Bluebird support so we can check it.';

export function membershipMobileHandoffErrorMessage(error: unknown): string {
  if (error instanceof MembershipMobileHandoffUnavailableError) return error.message;
  if (error instanceof MembershipMobileHandoffUrlError) return error.message;
  if (error instanceof TypeError) return 'Check your membership details and try again.';
  const typed = error as { code?: string; status?: number; serverCode?: string | null };
  if (typed?.code === 'network' || typed?.code === 'timeout') {
    return 'Bluebird couldn’t start mobile checkout. Please try again.';
  }
  if (typed?.serverCode === 'membership_price_changed') {
    return 'The price changed. Review the price again before continuing.';
  }
  if (
    typed?.serverCode === 'production_epd_required' ||
    typed?.serverCode === 'mobile_checkout_disabled'
  ) {
    return 'Mobile checkout isn’t available right now. No payment was submitted.';
  }
  if (typed?.code === 'session_expired' || typed?.status === 401) {
    return 'Your session expired. Sign in again to continue checkout.';
  }
  return 'Bluebird couldn’t open membership checkout. Please try again.';
}
