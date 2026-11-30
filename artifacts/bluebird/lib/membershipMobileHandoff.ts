import * as SecureStore from 'expo-secure-store';
import * as WebBrowser from 'expo-web-browser';
import {
  clearMembershipActivationAttempts,
  parseMembershipActivationAttempt,
  readMembershipActivationAttempt,
  rememberMembershipActivationAttempt,
  type StoredMembershipActivationAttempt,
} from './membershipActivation';
import {
  MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID,
  MembershipMobileHandoffUrlError,
  isValidMembershipHandoffUrl,
} from './membershipMobileHandoffCore';

export {
  MEMBERSHIP_ACTIVATION_ATTEMPT_BY_ID_PATH,
  MEMBERSHIP_MOBILE_CHECKOUT_HANDOFF_PATH,
  MEMBERSHIP_MOBILE_CHECKOUT_RETURN_HOST,
  MEMBERSHIP_MOBILE_CHECKOUT_RETURN_PATH,
  MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID,
  MembershipMobileHandoffUnavailableError,
  MembershipMobileHandoffUrlError,
  buildMembershipMobileHandoffBody,
  isValidMembershipHandoffUrl,
  membershipMobileCheckoutAssociatedDomainRequirement,
  membershipMobileHandoffAllowed,
  membershipHandoffRequiresNewQuote,
  membershipMobileHandoffErrorMessage,
  MEMBERSHIP_HANDOFF_UNREADABLE_RESPONSE_MESSAGE,
  membershipMobileHandoffPhaseCopy,
  parseMembershipMobileCheckoutReturnUrl,
  parseMembershipMobileHandoffResponse,
  resolveMembershipHandoffPhase,
  type MembershipMobileHandoffInput,
  type MembershipMobileHandoffResponse,
  type MembershipMobileHandoffTier,
} from './membershipMobileHandoffCore';

const PERSISTED_ATTEMPT_KEY = 'bb.membership.activationAttempt.v1';

export async function openMembershipMobileHandoffBrowser(
  handoffUrl: string,
  openBrowser: (url: string) => Promise<unknown> = (url) => WebBrowser.openBrowserAsync(url),
): Promise<'opened' | 'blocked'> {
  if (!isValidMembershipHandoffUrl(handoffUrl)) throw new MembershipMobileHandoffUrlError();
  try {
    await openBrowser(handoffUrl);
    return 'opened';
  } catch {
    return 'blocked';
  }
}

export async function persistMembershipActivationAttempt(
  attempt: StoredMembershipActivationAttempt & { expiresAt?: string | null },
): Promise<void> {
  rememberMembershipActivationAttempt(attempt);
  const payload = JSON.stringify({
    clerkUserId: attempt.clerkUserId,
    attemptId: attempt.attemptId,
    targetTier: attempt.targetTier,
    operation: attempt.operation,
    status: attempt.status,
    ...(attempt.expiresAt ? { expiresAt: attempt.expiresAt } : {}),
  });
  try {
    await SecureStore.setItemAsync(PERSISTED_ATTEMPT_KEY, payload);
  } catch {
    // Memory recovery still works for the current session.
  }
}

export async function loadPersistedMembershipActivationAttempt(
  clerkUserId: string,
): Promise<StoredMembershipActivationAttempt | null> {
  const memory = readMembershipActivationAttempt(clerkUserId);
  if (memory) return memory;
  try {
    const raw = await SecureStore.getItemAsync(PERSISTED_ATTEMPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.clerkUserId !== clerkUserId) return null;
    if (
      typeof parsed.attemptId !== 'string'
      || !MEMBERSHIP_MOBILE_HANDOFF_ATTEMPT_ID.test(parsed.attemptId)
    ) return null;
    if (parsed.targetTier !== 'base' && parsed.targetTier !== 'plus') return null;
    if (parsed.operation !== 'purchase' && parsed.operation !== 'upgrade') return null;
    const attempt = parseMembershipActivationAttempt({
      attemptId: parsed.attemptId,
      status: parsed.status ?? 'awaiting_payment',
    });
    const stored: StoredMembershipActivationAttempt = {
      clerkUserId,
      attemptId: attempt.attemptId,
      targetTier: parsed.targetTier,
      operation: parsed.operation,
      status: attempt.status,
    };
    rememberMembershipActivationAttempt(stored);
    return stored;
  } catch {
    return null;
  }
}

export async function clearPersistedMembershipActivationAttempt(): Promise<void> {
  clearMembershipActivationAttempts();
  try {
    await SecureStore.deleteItemAsync(PERSISTED_ATTEMPT_KEY);
  } catch {
    // Ignore SecureStore failures after memory clear.
  }
}
