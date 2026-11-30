export type ClerkPhoneAuthMode = 'sign-in' | 'sign-up';
export type ClerkPhoneAuthFailureStage =
  | 'input'
  | 'create'
  | 'code-preparation'
  | 'response'
  | 'verification'
  | 'password'
  | 'session-activation'
  | 'resend'
  | 'navigation';

export interface ClerkPhoneAuthAttempt {
  status: string | null;
  createdSessionId: string | null;
  phoneVerificationStatus?: string | null;
}

export interface ClerkPhoneAuthActions {
  startSignIn: (phoneNumber: string) => Promise<ClerkPhoneAuthAttempt>;
  /**
   * Resolves with the session id when Clerk finishes the sign-up on create,
   * which happens when this client already verified the phone number.
   */
  startSignUp: (phoneNumber: string) => Promise<{ completedSessionId: string | null }>;
  resendSignIn: () => Promise<void>;
  resendSignUp: () => Promise<void>;
  attemptSignIn: (code: string) => Promise<ClerkPhoneAuthAttempt>;
  attemptSignUp: (code: string) => Promise<ClerkPhoneAuthAttempt>;
  setActive: (sessionId: string) => Promise<void>;
}

export interface ClerkPhoneAuthDiagnostic {
  stage: ClerkPhoneAuthFailureStage;
  flowRequestCount: number;
  clerkStatus: string | null;
  errorCode: string | null;
}

export interface ClerkPhoneAuthDiagnostics {
  nextRequestCount: () => number;
  log: (event: ClerkPhoneAuthDiagnostic) => void;
}

export type ClerkAuthBusyAction = 'request' | 'verify' | 'password' | 'resend';

export function createClerkAuthActionGuard(onBusyChange: (action: ClerkAuthBusyAction | null) => void) {
  let pending = false;

  return {
    run: async <T>(
      action: ClerkAuthBusyAction,
      operation: () => Promise<T>,
    ): Promise<{ accepted: true; value: T } | { accepted: false }> => {
      if (pending) return { accepted: false };
      pending = true;
      onBusyChange(action);
      try {
        return { accepted: true, value: await operation() };
      } finally {
        pending = false;
        onBusyChange(null);
      }
    },
  };
}

export interface ClerkSignInPhoneAttempt extends ClerkPhoneAuthAttempt {
  supportedFirstFactors: ClerkSignInSupportedFirstFactor[] | null;
  firstFactorVerification: { status: string | null };
  prepareFirstFactor: (params: {
    strategy: 'phone_code';
    phoneNumberId: string;
  }) => Promise<ClerkSignInPhoneAttempt>;
}

export type ClerkSignInSupportedFirstFactor =
  | { strategy: 'phone_code'; phoneNumberId: string }
  | { strategy: string; phoneNumberId?: string };

export interface ClerkSignInPhoneResource {
  create: (params: { identifier: string }) => Promise<ClerkSignInPhoneAttempt>;
  supportedFirstFactors: ClerkSignInSupportedFirstFactor[] | null;
  prepareFirstFactor: (params: {
    strategy: 'phone_code';
    phoneNumberId: string;
  }) => Promise<ClerkSignInPhoneAttempt>;
  attemptFirstFactor: (params: { strategy: 'phone_code'; code: string }) => Promise<ClerkSignInPhoneAttempt>;
}

export interface ClerkSignUpPhoneAttempt extends ClerkPhoneAuthAttempt {
  verifications: { phoneNumber: { status: string | null } };
  preparePhoneNumberVerification: (params: { strategy: 'phone_code' }) => Promise<ClerkSignUpPhoneAttempt>;
}

export interface ClerkSignUpPhoneResource {
  create: (params: { phoneNumber: string }) => Promise<ClerkSignUpPhoneAttempt>;
  preparePhoneNumberVerification: (params: { strategy: 'phone_code' }) => Promise<ClerkSignUpPhoneAttempt>;
  attemptPhoneNumberVerification: (params: { code: string }) => Promise<ClerkSignUpPhoneAttempt>;
}

export function createClerkPhoneAuthActions(input: {
  signIn: ClerkSignInPhoneResource;
  signUp: ClerkSignUpPhoneResource;
  setActive: (params: { session: string }) => Promise<unknown>;
  signOut?: () => Promise<unknown>;
  diagnostics?: ClerkPhoneAuthDiagnostics;
}): ClerkPhoneAuthActions {
  async function closeUnexpectedSession(): Promise<void> {
    if (!input.signOut) return;
    try {
      await input.signOut();
    } catch {
      // The visible authentication error remains the result of this attempt.
    }
  }

  return {
    startSignIn: async (phoneNumber) => {
      let attempt: ClerkSignInPhoneAttempt;
      try {
        attempt = await runClerkRequest(
          'create',
          () => input.signIn.create({ identifier: phoneNumber }),
          input.diagnostics,
        );
      } catch (error) {
        if (getClerkErrorCode(error) === 'session_exists') await closeUnexpectedSession();
        throw error;
      }
      let phoneNumberId: string;
      try {
        phoneNumberId = getRequiredPhoneNumberId(attempt.supportedFirstFactors);
      } catch (error) {
        throw new ClerkPhoneAuthStageError('code-preparation', error);
      }
      const prepared = await runClerkRequest(
        'code-preparation',
        () => attempt.prepareFirstFactor({
          strategy: 'phone_code',
          phoneNumberId,
        }),
        input.diagnostics,
      );
      return {
        status: prepared.status,
        createdSessionId: prepared.createdSessionId,
        phoneVerificationStatus: prepared.firstFactorVerification?.status ?? null,
      };
    },
    startSignUp: async (phoneNumber) => {
      const attempt = await runClerkRequest(
        'create',
        () => input.signUp.create({ phoneNumber }),
        input.diagnostics,
      );
      if (
        attempt.status === 'complete' &&
        attempt.createdSessionId &&
        attempt.verifications?.phoneNumber?.status === 'verified'
      ) {
        // This client already verified the phone, so Clerk completed the
        // sign-up on create. Keep that session instead of discarding it.
        return { completedSessionId: attempt.createdSessionId };
      }
      if (attempt.status === 'complete') {
        await closeUnexpectedSession();
        throw new ClerkPhoneAuthStageError('response', Object.assign(
          new Error('Phone verification was not started.'),
          { code: 'phone_verification_not_started' },
        ));
      }
      await runClerkRequest(
        'code-preparation',
        () => attempt.preparePhoneNumberVerification({ strategy: 'phone_code' }),
        input.diagnostics,
      );
      return { completedSessionId: null };
    },
    resendSignIn: async () => {
      const phoneNumberId = getRequiredPhoneNumberId(input.signIn.supportedFirstFactors);
      await runClerkRequest(
        'resend',
        () => input.signIn.prepareFirstFactor({
          strategy: 'phone_code',
          phoneNumberId,
        }),
        input.diagnostics,
      );
    },
    resendSignUp: async () => {
      await runClerkRequest(
        'resend',
        () => input.signUp.preparePhoneNumberVerification({ strategy: 'phone_code' }),
        input.diagnostics,
      );
    },
    attemptSignIn: async (code) => {
      const attempt = await runClerkRequest(
        'verification',
        () => input.signIn.attemptFirstFactor({ strategy: 'phone_code', code }),
        input.diagnostics,
      );
      return { status: attempt.status, createdSessionId: attempt.createdSessionId };
    },
    attemptSignUp: async (code) => {
      const attempt = await runClerkRequest(
        'verification',
        () => input.signUp.attemptPhoneNumberVerification({ code }),
        input.diagnostics,
      );
      return {
        status: attempt.status,
        createdSessionId: attempt.createdSessionId,
        phoneVerificationStatus: attempt.verifications.phoneNumber.status,
      };
    },
    setActive: async (sessionId) => {
      await runClerkRequest(
        'session-activation',
        () => input.setActive({ session: sessionId }),
        input.diagnostics,
      );
    },
  };
}

function getRequiredPhoneNumberId(
  factors: ClerkSignInSupportedFirstFactor[] | null,
): string {
  const phoneFactor = factors?.find((factor) => factor.strategy === 'phone_code');
  if (
    !phoneFactor ||
    typeof phoneFactor.phoneNumberId !== 'string' ||
    phoneFactor.phoneNumberId.trim().length === 0
  ) {
    throw Object.assign(new Error('Phone-code factor is unavailable.'), {
      code: 'phone_code_factor_unavailable',
    });
  }
  return phoneFactor.phoneNumberId;
}

export type ClerkPhoneAuthFailure = {
  ok: false;
  stage: ClerkPhoneAuthFailureStage;
  message: string;
};

export type ClerkPhoneAuthStartResult =
  | ClerkPhoneAuthFailure
  | {
      ok: true;
      /** 'signed-in': Clerk completed the sign-up and the session is active. */
      nextStep: 'code' | 'signed-in';
      mode?: ClerkPhoneAuthMode;
      phoneNumber: string;
      verificationPending?: boolean;
    };

export type ClerkPhoneAuthResult = ClerkPhoneAuthFailure | { ok: true };

class ClerkPhoneAuthStageError extends Error {
  constructor(
    readonly stage: ClerkPhoneAuthFailureStage,
    readonly originalError: unknown,
  ) {
    super('Clerk phone authentication stage failed.');
    this.name = 'ClerkPhoneAuthStageError';
  }
}

async function runClerkRequest<T>(
  stage: ClerkPhoneAuthFailureStage,
  action: () => Promise<T>,
  diagnostics?: ClerkPhoneAuthDiagnostics,
): Promise<T> {
  const flowRequestCount = diagnostics?.nextRequestCount() ?? 0;
  try {
    const result = await action();
    diagnostics?.log({
      stage,
      flowRequestCount,
      clerkStatus: getSafeClerkStatus(result),
      errorCode: null,
    });
    return result;
  } catch (error) {
    if (error instanceof ClerkPhoneAuthStageError) throw error;
    diagnostics?.log({
      stage,
      flowRequestCount,
      clerkStatus: getSafeClerkStatus(error),
      errorCode: getSafeClerkErrorCode(error),
    });
    throw new ClerkPhoneAuthStageError(stage, error);
  }
}

function getSafeClerkStatus(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  if ('status' in value && typeof value.status === 'number') {
    return Number.isInteger(value.status) && value.status >= 0 && value.status <= 999
      ? `http_${value.status}`
      : null;
  }
  if (
    'status' in value &&
    typeof value.status === 'string' &&
    /^[a-zA-Z0-9_-]{1,48}$/.test(value.status)
  ) {
    return value.status;
  }
  return null;
}

function getSafeClerkErrorCode(error: unknown): string | null {
  const code = getClerkErrorCode(error);
  return code && /^[a-zA-Z0-9_-]{1,80}$/.test(code) ? code : null;
}

function unwrapStageError(error: unknown): unknown {
  return error instanceof ClerkPhoneAuthStageError ? error.originalError : error;
}

function getFailureStage(
  error: unknown,
  fallback: ClerkPhoneAuthFailureStage,
): ClerkPhoneAuthFailureStage {
  return error instanceof ClerkPhoneAuthStageError ? error.stage : fallback;
}

/**
 * The dedicated App Review phone number, when configured for this build.
 * Empty or invalid values disable the password path. The password itself is
 * never configured here.
 */
export function configuredAppReviewPhoneNumber(): string | null {
  const configured = process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER;
  if (typeof configured !== 'string' || configured.trim() === '') return null;
  return normalizeClerkPhoneNumber(configured);
}

/** True only when both numbers normalize to the same E.164 value. */
export function isAppReviewSignInPhone(input: string): boolean {
  const configured = configuredAppReviewPhoneNumber();
  const entered = normalizeClerkPhoneNumber(input);
  return configured !== null && entered !== null && configured === entered;
}

export interface AppReviewPasswordSignInResource {
  create: (params: {
    strategy: 'password';
    identifier: string;
    password: string;
  }) => Promise<{ status: string | null; createdSessionId: string | null }>;
}

const INCOMPLETE_PASSWORD_STATUSES = new Set([
  'needs_client_trust',
  'needs_second_factor',
  'needs_new_password',
  'needs_first_factor',
  'needs_identifier',
  'needs_protect_check',
]);

/**
 * Clerk has no per-user Device Trust or MFA exemption. An incomplete password
 * sign-in stays signed out. This path does not prepare a second factor, because
 * that would send an SMS or email code.
 */
export async function signInWithAppReviewPassword(
  phoneInput: string,
  passwordInput: string,
  signIn: AppReviewPasswordSignInResource,
  setActive: (sessionId: string) => Promise<void>,
): Promise<ClerkPhoneAuthResult> {
  const phoneNumber = normalizeClerkPhoneNumber(phoneInput);
  if (!phoneNumber || !isAppReviewSignInPhone(phoneNumber)) {
    return {
      ok: false,
      stage: 'input',
      message: 'Enter the phone number for this account.',
    };
  }
  const password = passwordInput;
  if (password.trim() === '') {
    return {
      ok: false,
      stage: 'password',
      message: 'Enter the account password.',
    };
  }

  let attempt: { status: string | null; createdSessionId: string | null };
  try {
    attempt = await signIn.create({
      strategy: 'password',
      identifier: phoneNumber,
      password,
    });
  } catch (error) {
    return {
      ok: false,
      stage: 'password',
      message: getAppReviewPasswordErrorMessage(error),
    };
  }

  if (attempt.status !== 'complete' || !attempt.createdSessionId) {
    return {
      ok: false,
      stage: 'password',
      message: incompletePasswordSignInMessage(attempt.status),
    };
  }

  try {
    await setActive(attempt.createdSessionId);
  } catch {
    return {
      ok: false,
      stage: 'session-activation',
      message: 'The password was accepted, but we couldn’t finish signing you in. Try again.',
    };
  }
  return { ok: true };
}

function incompletePasswordSignInMessage(status: string | null): string {
  if (status === 'needs_client_trust') {
    return 'Clerk needs to verify this device before the password sign-in can finish. You’re still signed out. This app does not skip that check.';
  }
  if (status === 'needs_second_factor') {
    return 'This account needs another verification step. You’re still signed out.';
  }
  if (status && INCOMPLETE_PASSWORD_STATUSES.has(status)) {
    return 'Sign-in needs another step that isn’t available here. You’re still signed out.';
  }
  return 'Sign-in couldn’t be completed. You’re still signed out.';
}

function getAppReviewPasswordErrorMessage(error: unknown): string {
  const code = getClerkErrorCode(error);
  if (code === 'form_password_incorrect' || code === 'form_password_pwned' || code === 'form_password_validation_failed') {
    return 'That password is incorrect. You’re still signed out.';
  }
  if (code === 'form_identifier_not_found') {
    return 'No Bluebird account was found for that number. You’re still signed out.';
  }
  if (code === 'strategy_not_enabled' || code === 'form_password_not_set') {
    return 'Password sign-in isn’t available for this account. You’re still signed out.';
  }
  if (
    code === 'too_many_requests' ||
    code === 'too_many_attempts' ||
    code === 'rate_limit_exceeded' ||
    (typeof error === 'object' && error !== null && 'status' in error && error.status === 429)
  ) {
    return 'Too many sign-in attempts. Wait a few minutes and try again. You’re still signed out.';
  }
  if (isClerkNetworkFailure(error)) {
    return 'We couldn’t reach Bluebird. Check your connection and try again. You’re still signed out.';
  }
  return 'Sign-in couldn’t be completed. You’re still signed out.';
}

export function normalizeClerkPhoneNumber(input: string): string | null {
  const trimmed = input.trim();
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');

  if (trimmed.startsWith('+')) {
    const normalized = `+${digits}`;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }

  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return null;
}

export function getClerkAuthErrorMessage(
  error: unknown,
  mode?: ClerkPhoneAuthMode,
  fallbackStage: ClerkPhoneAuthFailureStage = 'verification',
): string {
  const stage = getFailureStage(error, fallbackStage);
  const originalError = unwrapStageError(error);
  const code = getClerkErrorCode(originalError);

  if (code === 'phone_verification_not_started') {
    return 'We couldn’t text that number. Sign out, then try the phone number saved on your Bluebird account.';
  }
  if (code === 'session_exists') {
    return 'You’re already signed in. Sign out, then request a code for the phone number on your Bluebird account.';
  }
  if (code === 'form_identifier_exists' || code === 'identifier_exists' || code === 'form_phone_number_exists') {
    return 'That phone number already has a Bluebird account. Sign in instead.';
  }
  if (code === 'form_identifier_not_found' && isExplicitMissingIdentifierError(originalError)) {
    return mode === 'sign-up'
      ? 'We couldn’t start an account with that number. Check the number and try again.'
      : 'No Bluebird account was found for that number. Check it or create an account.';
  }
  if (code === 'form_code_incorrect' || code === 'form_code_expired' || code === 'verification_expired') {
    return code === 'form_code_incorrect'
      ? 'That code is incorrect. Check the SMS and try again.'
      : 'That code has expired. Request a new code and try again.';
  }
  if (code === 'form_param_format_invalid' || code === 'form_identifier_invalid') {
    return 'Enter a valid phone number, including the country code for numbers outside the US.';
  }
  if (isClerkNetworkFailure(originalError)) {
    return stage === 'verification'
      ? 'We couldn’t verify the code. Check your connection or request a new code.'
      : 'We couldn’t reach Bluebird. Check your connection and try again.';
  }
  if (
    code === 'verification_strategy_not_enabled' ||
    code === 'strategy_not_enabled' ||
    code === 'phone_number_verification_not_enabled' ||
    code === 'signup_phone_verification_unavailable'
  ) {
    return 'Phone verification isn’t available for sign-up yet. Contact Bluebird support.';
  }
  if (
    code === 'phone_code_factor_unavailable'
  ) {
    return 'SMS sign-in isn’t available for this account yet. Contact Bluebird support.';
  }
  if (
    (typeof originalError === 'object' &&
      originalError !== null &&
      'status' in originalError &&
      originalError.status === 429) ||
    code === 'verification_code_too_many_requests' ||
    code === 'verification_attempts_exceeded' ||
    code === 'too_many_attempts' ||
    code === 'too_many_requests' ||
    code === 'rate_limit_exceeded' ||
    code === 'signup_rate_limit_exceeded'
  ) {
    const retryAfter = getSafeRetryAfterSeconds(originalError);
    const waitText = retryAfter
      ? `Wait ${formatWaitDuration(retryAfter)} before trying again.`
      : 'Wait a few minutes before requesting another code.';
    return `Too many verification attempts. ${waitText} SMS can take a moment to arrive.`;
  }

  if (stage === 'create') {
    return 'We couldn’t start sign-in. Check the phone number and try again.';
  }
  if (stage === 'code-preparation') {
    return 'We couldn’t send the verification code. Try again.';
  }
  if (stage === 'response') {
    return 'We couldn’t confirm that a code was sent. Try again or check the phone number.';
  }
  if (stage === 'resend') {
    return 'We couldn’t resend the code. Check your connection and try again.';
  }
  if (stage === 'verification') {
    return 'That code couldn’t be verified. Check it or request a new one.';
  }
  if (stage === 'session-activation') {
    return 'The code was accepted, but we couldn’t finish signing you in. Try verifying again.';
  }
  if (stage === 'navigation') {
    return 'You’re signed in, but we couldn’t open your account. Try again.';
  }

  return 'Sign-in couldn’t be completed. Please try again.';
}

function getSafeRetryAfterSeconds(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('retryAfter' in error)) return null;
  const retryAfter = error.retryAfter;
  return typeof retryAfter === 'number' &&
    Number.isFinite(retryAfter) &&
    retryAfter > 0 &&
    retryAfter <= 24 * 60 * 60
    ? Math.ceil(retryAfter)
    : null;
}

function formatWaitDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

export async function beginClerkPhoneAuth(
  mode: ClerkPhoneAuthMode,
  phoneInput: string,
  actions: ClerkPhoneAuthActions,
): Promise<ClerkPhoneAuthStartResult> {
  const phoneNumber = normalizeClerkPhoneNumber(phoneInput);
  if (!phoneNumber) {
    return {
      ok: false,
      stage: 'input',
      message: 'Enter a valid phone number. Use 10 US digits or include an international country code starting with +.',
    };
  }

  try {
    if (mode === 'sign-in') {
      let attempt: ClerkPhoneAuthAttempt;
      try {
        attempt = await actions.startSignIn(phoneNumber);
      } catch (error) {
        if (!isExplicitMissingIdentifierError(error)) throw error;
        try {
          return { ...(await startSignUpAndActivate(phoneNumber, actions)), mode: 'sign-up' };
        } catch (signUpError) {
          if (!isSignUpCompletedWithoutVerifiedPhone(signUpError)) throw signUpError;
          // Clerk created the account on create but did not report a verified
          // phone, so that session was signed out. The account now exists:
          // continue once with the normal sign-in SMS instead of asking the
          // member to press the button again. Only this one SMS is sent.
          attempt = await startSignInAfterCompletedSignUp(phoneNumber, actions, signUpError);
        }
      }
      const verificationPending =
        attempt.status === 'needs_first_factor' &&
        attempt.phoneVerificationStatus === 'unverified';
      if (!verificationPending) {
        return {
          ok: false,
          stage: 'response',
          message: getClerkAuthErrorMessage(null, mode, 'response'),
        };
      }
      return {
        ok: true,
        nextStep: 'code',
        phoneNumber,
        verificationPending,
      };
    }
    return await startSignUpAndActivate(phoneNumber, actions);
  } catch (error) {
    return {
      ok: false,
      stage: getFailureStage(error, 'create'),
      message: getClerkAuthErrorMessage(error, mode, 'create'),
    };
  }
}

function isSignUpCompletedWithoutVerifiedPhone(error: unknown): boolean {
  return getClerkErrorCode(unwrapStageError(error)) === 'phone_verification_not_started';
}

async function startSignInAfterCompletedSignUp(
  phoneNumber: string,
  actions: ClerkPhoneAuthActions,
  signUpError: unknown,
): Promise<ClerkPhoneAuthAttempt> {
  try {
    return await actions.startSignIn(phoneNumber);
  } catch (error) {
    // No account to sign in to: keep the original sign-up error.
    if (isExplicitMissingIdentifierError(error)) throw signUpError;
    throw error;
  }
}

async function startSignUpAndActivate(
  phoneNumber: string,
  actions: ClerkPhoneAuthActions,
): Promise<Extract<ClerkPhoneAuthStartResult, { ok: true }>> {
  const { completedSessionId } = await actions.startSignUp(phoneNumber);
  if (completedSessionId) {
    await actions.setActive(completedSessionId);
    return { ok: true, nextStep: 'signed-in', phoneNumber };
  }
  return { ok: true, nextStep: 'code', phoneNumber };
}

/**
 * Clerk documents form_identifier_not_found in the sign-in-or-up flow as the
 * signal to begin sign-up. Do not infer a missing account from an HTTP status.
 */
function isExplicitMissingIdentifierError(error: unknown): boolean {
  error = unwrapStageError(error);
  if (typeof error !== 'object' || error === null || !('errors' in error) || !Array.isArray(error.errors)) {
    return false;
  }
  const firstError: unknown = error.errors[0];
  return (
    typeof firstError === 'object' &&
    firstError !== null &&
    'code' in firstError &&
    firstError.code === 'form_identifier_not_found'
  );
}

export async function resendClerkPhoneCode(
  mode: ClerkPhoneAuthMode,
  actions: ClerkPhoneAuthActions,
): Promise<ClerkPhoneAuthResult> {
  try {
    if (mode === 'sign-in') await actions.resendSignIn();
    else await actions.resendSignUp();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      stage: getFailureStage(error, 'resend'),
      message: getClerkAuthErrorMessage(error, mode, 'resend'),
    };
  }
}

export async function verifyClerkPhoneCode(
  mode: ClerkPhoneAuthMode,
  codeInput: string,
  actions: ClerkPhoneAuthActions,
): Promise<ClerkPhoneAuthResult> {
  const code = codeInput.trim();
  if (!/^\d{4,8}$/.test(code)) {
    return {
      ok: false,
      stage: 'verification',
      message: 'Enter the verification code from the SMS.',
    };
  }

  try {
    const attempt = mode === 'sign-in'
      ? await actions.attemptSignIn(code)
      : await actions.attemptSignUp(code);

    if (mode === 'sign-up' && attempt.phoneVerificationStatus !== 'verified') {
      return {
        ok: false,
        stage: 'verification',
        message: 'We couldn’t verify this phone number. You’re still signed out. Request a new code, or contact Bluebird support if this keeps happening.',
      };
    }
    if (attempt.status !== 'complete' || !attempt.createdSessionId) {
      return {
        ok: false,
        stage: 'verification',
        message: mode === 'sign-in'
          ? 'Sign-in needs an extra step that isn’t available in the app. You’re still signed out. Contact Bluebird support for help.'
          : 'Creating your account needs details we can’t collect in the app. You’re still signed out. Contact Bluebird support for help.',
      };
    }

    await actions.setActive(attempt.createdSessionId);
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      stage: getFailureStage(error, 'verification'),
      message: getClerkAuthErrorMessage(error, mode, 'verification'),
    };
  }
}

function getClerkErrorCode(error: unknown): string | null {
  error = unwrapStageError(error);
  if (typeof error !== 'object' || error === null) return null;
  const topLevelCode = 'code' in error && typeof error.code === 'string' ? error.code : null;
  const firstErrorCode = firstClerkErrorCode(error);
  if (firstErrorCode && (topLevelCode === null || topLevelCode === 'api_response_error')) return firstErrorCode;
  return topLevelCode;
}

function firstClerkErrorCode(error: object): string | null {
  if (!('errors' in error) || !Array.isArray(error.errors)) return null;
  const firstError: unknown = error.errors[0];
  if (
    typeof firstError !== 'object' ||
    firstError === null ||
    !('code' in firstError) ||
    typeof firstError.code !== 'string'
  ) {
    return null;
  }
  return firstError.code;
}

export function isClerkNetworkFailure(error: unknown): boolean {
  error = unwrapStageError(error);
  if (error instanceof TypeError) return true;
  if (typeof error !== 'object' || error === null) return false;
  if (
    'status' in error &&
    typeof error.status === 'number' &&
    (error.status === 0 || error.status >= 500)
  ) {
    return true;
  }
  const code = getClerkErrorCode(error);
  return code === 'network_error' || code === 'clerk_network_error' || code === 'fetch_failed';
}
