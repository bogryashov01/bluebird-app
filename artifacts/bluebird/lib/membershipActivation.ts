export const MEMBERSHIP_ACTIVATION_ATTEMPT_PATH = '/membership/activation-attempt';

export const MEMBERSHIP_ACTIVATION_ATTEMPT_STATUSES = [
  'created',
  'processing',
  'provider_succeeded',
  'awaiting_payment',
  'succeeded',
  'failed',
  'completed',
  'reconciliation_required',
] as const;

/**
 * Task #1901 contract: these outcomes are not final, and awaiting_payment is
 * not a guaranteed pre-submission state. The existing attempt is recovered;
 * a new payment is never offered while one of these is current.
 */
export const MEMBERSHIP_UNRESOLVED_ATTEMPT_STATUSES = [
  'awaiting_payment',
  'processing',
  'provider_succeeded',
  'reconciliation_required',
] as const;

export type MembershipActivationAttemptStatus =
  (typeof MEMBERSHIP_ACTIVATION_ATTEMPT_STATUSES)[number];

export type MembershipPaymentPhase =
  | 'unavailable'
  | 'processing'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'declined'
  | 'canceled'
  | 'unknown'
  | 'reconciliation_required';

export interface MembershipActivationAttempt {
  attemptId: string;
  status: MembershipActivationAttemptStatus;
}

export interface MembershipActivationSnapshot {
  isMember: boolean;
  tier: 'base' | 'plus' | null;
  status: 'active' | 'canceled' | 'expired' | 'pending_payment' | null;
  paymentStatus: 'none' | 'pending' | 'succeeded' | 'failed' | null;
}

const ATTEMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseMembershipActivationAttempt(value: unknown): MembershipActivationAttempt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('membershipActivationAttempt');
  }
  const record = value as Record<string, unknown>;
  // POST /membership/activation-attempt returns `attemptId`; the
  // GET /membership/activation-attempt/{id} status read returns `activationAttemptId`.
  const id = record.attemptId ?? record.activationAttemptId;
  if (typeof id !== 'string' || !ATTEMPT_ID.test(id)) {
    throw new TypeError('membershipActivationAttempt.attemptId');
  }
  if (!MEMBERSHIP_ACTIVATION_ATTEMPT_STATUSES.includes(record.status as MembershipActivationAttemptStatus)) {
    throw new TypeError('membershipActivationAttempt.status');
  }
  return {
    attemptId: id.toLowerCase(),
    status: record.status as MembershipActivationAttemptStatus,
  };
}

export function buildMembershipActivationAttemptBody(): Record<string, never> {
  return {};
}

/**
 * In-memory attempt for the signed-in account. Payment tokens are never stored.
 * Sign-out and account changes clear it.
 */
export interface StoredMembershipActivationAttempt {
  clerkUserId: string;
  attemptId: string;
  targetTier: 'base' | 'plus';
  operation: 'purchase' | 'upgrade';
  status: MembershipActivationAttemptStatus;
}

let storedAttempt: StoredMembershipActivationAttempt | null = null;

export function rememberMembershipActivationAttempt(
  attempt: StoredMembershipActivationAttempt,
): void {
  if (!attempt.clerkUserId.trim() || !ATTEMPT_ID.test(attempt.attemptId)) {
    throw new TypeError('membershipActivationAttempt.attemptId');
  }
  storedAttempt = {
    clerkUserId: attempt.clerkUserId,
    attemptId: attempt.attemptId.toLowerCase(),
    targetTier: attempt.targetTier,
    operation: attempt.operation,
    status: attempt.status,
  };
}

export function readMembershipActivationAttempt(
  clerkUserId: string,
): StoredMembershipActivationAttempt | null {
  if (!storedAttempt || storedAttempt.clerkUserId !== clerkUserId) return null;
  return storedAttempt;
}

export function clearMembershipActivationAttempts(): void {
  storedAttempt = null;
}

export function updateMembershipActivationAttemptStatus(
  clerkUserId: string,
  status: MembershipActivationAttemptStatus,
): StoredMembershipActivationAttempt | null {
  if (!storedAttempt || storedAttempt.clerkUserId !== clerkUserId) return null;
  storedAttempt = { ...storedAttempt, status };
  return storedAttempt;
}

export function interpretMembershipActivation(input: {
  snapshot: MembershipActivationSnapshot;
  targetTier: 'base' | 'plus';
  operation: 'purchase' | 'upgrade';
  attemptStatus: MembershipActivationAttemptStatus | null;
}): MembershipPaymentPhase {
  if (input.attemptStatus === 'reconciliation_required') return 'reconciliation_required';
  if (input.attemptStatus === 'failed') return 'declined';
  // A failed payment on the membership may belong to an earlier attempt. It
  // never overrides an attempt whose own outcome is still unresolved.
  if (
    input.snapshot.paymentStatus === 'failed' &&
    !MEMBERSHIP_UNRESOLVED_ATTEMPT_STATUSES.includes(input.attemptStatus as never)
  ) return 'declined';
  const targetActive = input.snapshot.isMember === true
    && input.snapshot.status === 'active'
    && input.snapshot.tier === input.targetTier
    && input.snapshot.paymentStatus === 'succeeded';
  if (targetActive) return 'confirmed';
  if (
    input.snapshot.status === 'pending_payment' ||
    input.snapshot.paymentStatus === 'pending' ||
    input.attemptStatus === 'awaiting_payment' ||
    input.attemptStatus === 'provider_succeeded' ||
    input.attemptStatus === 'succeeded' ||
    input.attemptStatus === 'completed' ||
    input.attemptStatus === 'processing' ||
    input.attemptStatus === 'created'
  ) {
    if (input.attemptStatus === 'created' || input.attemptStatus === 'processing') return 'processing';
    return 'awaiting_confirmation';
  }
  return 'unknown';
}

export function membershipChargeRetry(input: {
  phase: MembershipPaymentPhase;
  paymentDetailsChanged: boolean;
  membershipReadSucceeded: boolean;
}): { reuseAttemptId: boolean; createNewAttempt: boolean; submitCharge: boolean } {
  if (input.phase === 'confirmed' || input.phase === 'unavailable') {
    return { reuseAttemptId: false, createNewAttempt: false, submitCharge: false };
  }
  if (input.phase === 'canceled') {
    // No payment reached Bluebird for the closed attempt.
    return { reuseAttemptId: false, createNewAttempt: true, submitCharge: false };
  }
  if (input.phase === 'declined') {
    return {
      reuseAttemptId: false,
      createNewAttempt: input.paymentDetailsChanged,
      submitCharge: false,
    };
  }
  if (!input.membershipReadSucceeded && input.phase === 'unknown') {
    return { reuseAttemptId: true, createNewAttempt: false, submitCharge: false };
  }
  return { reuseAttemptId: true, createNewAttempt: false, submitCharge: false };
}

export const MEMBERSHIP_ACTIVATION_POLL_DELAYS_MS = [1000, 2000, 4000, 8000] as const;

export async function pollAuthoritativeMembership(input: {
  signal: AbortSignal;
  read: () => Promise<MembershipActivationSnapshot>;
  interpret: (snapshot: MembershipActivationSnapshot) => MembershipPaymentPhase;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  delays?: readonly number[];
}): Promise<{ phase: MembershipPaymentPhase; reads: number }> {
  const delays = input.delays ?? MEMBERSHIP_ACTIVATION_POLL_DELAYS_MS;
  let reads = 0;
  let phase: MembershipPaymentPhase = 'unknown';
  for (let index = 0; index <= delays.length; index += 1) {
    if (input.signal.aborted) return { phase: 'unknown', reads };
    try {
      const snapshot = await input.read();
      reads += 1;
      if (input.signal.aborted) return { phase: 'unknown', reads };
      phase = input.interpret(snapshot);
    } catch {
      return { phase: 'unknown', reads };
    }
    if (
      phase === 'confirmed' ||
      phase === 'declined' ||
      phase === 'reconciliation_required'
    ) return { phase, reads };
    const delay = delays[index];
    if (delay === undefined) return { phase, reads };
    try {
      await input.sleep(delay, input.signal);
    } catch {
      return { phase: 'unknown', reads };
    }
  }
  return { phase, reads };
}

export function membershipPaymentPhaseCopy(phase: MembershipPaymentPhase): { title: string; body: string } {
  switch (phase) {
    case 'processing':
      return { title: 'Processing payment', body: 'Bluebird is still processing this payment.' };
    case 'awaiting_confirmation':
      return {
        title: 'Awaiting payment confirmation',
        body: 'Payment is not confirmed yet. Membership access stays unchanged.',
      };
    case 'confirmed':
      return {
        title: 'Payment confirmed',
        body: 'Membership status was confirmed from your Bluebird account.',
      };
    case 'declined':
      return {
        title: 'Payment declined',
        body: 'The payment was declined. A new attempt is available after the payment details change.',
      };
    case 'canceled':
      return {
        title: 'Checkout closed',
        body: 'Bluebird hasn’t received a payment for this checkout. Membership access stays unchanged, and you can start checkout again.',
      };
    case 'unknown':
      return {
        title: 'Payment status unknown',
        body: 'Bluebird could not confirm the payment. The original attempt is kept, and no new charge is submitted.',
      };
    case 'reconciliation_required':
      return {
        title: 'Reconciliation required',
        body: 'This payment needs review. No new charge is submitted.',
      };
    case 'unavailable':
      return {
        title: 'Payment',
        body: 'Card payment isn’t available in this version. No payment will be submitted.',
      };
  }
}
