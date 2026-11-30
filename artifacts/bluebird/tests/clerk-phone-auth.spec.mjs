import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  beginClerkPhoneAuth,
  createClerkAuthActionGuard,
  createClerkPhoneAuthActions,
  isAppReviewSignInPhone,
  normalizeClerkPhoneNumber,
  resendClerkPhoneCode,
  signInWithAppReviewPassword,
  verifyClerkPhoneCode,
} from "../scripts/.clerk-phone-auth.test.mjs";

function makeResources(overrides = {}) {
  const calls = [];
  const supportedFirstFactors = overrides.supportedFirstFactors ?? [
    { strategy: "email_code", emailAddressId: "mock-email-id" },
    { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" },
    { strategy: "phone_code", phoneNumberId: "mock-secondary-phone-id" },
  ];
  const signInAttempt = {
    status: "needs_first_factor",
    createdSessionId: null,
    supportedFirstFactors,
    firstFactorVerification: { status: "unverified" },
    prepareFirstFactor: async (params) => {
      calls.push(["prepare-sign-in-code", params]);
      if (overrides.prepareSignInError) throw overrides.prepareSignInError;
      return overrides.preparedSignInResult ?? signInAttempt;
    },
  };
  const signUpAttempt = {
    verifications: { phoneNumber: { status: "unverified" } },
    preparePhoneNumberVerification: async (params) => {
      calls.push(["prepare-sign-up-code", params]);
      if (overrides.prepareSignUpError) throw overrides.prepareSignUpError;
      return signUpAttempt;
    },
  };
  const signIn = {
    supportedFirstFactors,
    create: async (params) => {
      calls.push(["create-sign-in", params]);
      if (overrides.createSignInError) throw overrides.createSignInError;
      return signInAttempt;
    },
    prepareFirstFactor: async (params) => {
      calls.push(["resend-sign-in-code", params]);
      if (overrides.resendSignInError) throw overrides.resendSignInError;
      return signInAttempt;
    },
    attemptFirstFactor: async (params) => {
      calls.push(["attempt-sign-in-code", params]);
      const next = overrides.signInAttempts?.shift() ?? {
        status: "complete",
        createdSessionId: "mock-session-id",
      };
      if (next.error) throw next.error;
      return next;
    },
  };
  const signUp = {
    create: async (params) => {
      calls.push(["create-sign-up", params]);
      if (overrides.createSignUpError) throw overrides.createSignUpError;
      return overrides.signUpCreateResult ?? signUpAttempt;
    },
    preparePhoneNumberVerification: async (params) => {
      calls.push(["resend-sign-up-code", params]);
      if (overrides.resendSignUpError) throw overrides.resendSignUpError;
      return signUpAttempt;
    },
    attemptPhoneNumberVerification: async (params) => {
      calls.push(["attempt-sign-up-code", params]);
      const next = overrides.signUpAttempts?.shift() ?? {
        status: "complete",
        createdSessionId: "mock-session-id",
        verifications: { phoneNumber: { status: "verified" } },
      };
      if (next.error) throw next.error;
      return next;
    },
  };
  let activationCalls = 0;
  const actions = createClerkPhoneAuthActions({
    signIn,
    signUp,
    diagnostics: overrides.diagnostics,
    signOut: async () => {
      calls.push(["sign-out"]);
      await overrides.signOut?.();
    },
    setActive: async (params) => {
      calls.push(["set-active", params]);
      activationCalls += 1;
      if (overrides.setActiveError && activationCalls === 1) throw overrides.setActiveError;
    },
  });
  return { actions, calls, getActivationCalls: () => activationCalls };
}

test("phone normalization accepts US and international synthetic numbers only", () => {
  assert.equal(normalizeClerkPhoneNumber("(555) 555-0199"), "+15555550199");
  assert.equal(normalizeClerkPhoneNumber("1 555 555 0199"), "+15555550199");
  assert.equal(normalizeClerkPhoneNumber("+44 20 7946 0958"), "+442079460958");
  assert.equal(normalizeClerkPhoneNumber("+380 99 000 00 00"), "+380990000000");
  for (const invalid of ["", "55512", "55555501999", "+0123456789", "+1234567", "+44abc2079460958", "++442079460958"]) {
    assert.equal(normalizeClerkPhoneNumber(invalid), null);
  }
});

test("Ukrainian E.164 input reaches mocked Clerk sign-in and sign-up unchanged without network calls", async () => {
  const phoneNumber = "+380990000000";
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected network request");
  };
  try {
    const signInFixture = makeResources();
    const signInStarted = await beginClerkPhoneAuth(
      "sign-in",
      "+380 99 000 00 00",
      signInFixture.actions,
    );
    assert.deepEqual(signInStarted, {
      ok: true,
      nextStep: "code",
      phoneNumber,
      verificationPending: true,
    });
    assert.deepEqual(signInFixture.calls, [
      ["create-sign-in", { identifier: phoneNumber }],
      ["prepare-sign-in-code", { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" }],
    ]);
    assert.equal(signInFixture.getActivationCalls(), 0);

    const signUpFixture = makeResources();
    const signUpStarted = await beginClerkPhoneAuth(
      "sign-up",
      "+380 99 000 00 00",
      signUpFixture.actions,
    );
    assert.deepEqual(signUpStarted, {
      ok: true,
      nextStep: "code",
      phoneNumber,
    });
    assert.deepEqual(signUpFixture.calls, [
      ["create-sign-up", { phoneNumber }],
      ["prepare-sign-up-code", { strategy: "phone_code" }],
    ]);
    assert.equal(signUpFixture.getActivationCalls(), 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("sign-in selects the phone-code factor and forwards its ID before verifying", async () => {
  const fixture = makeResources();
  const started = await beginClerkPhoneAuth("sign-in", "(555) 555-0199", fixture.actions);
  assert.deepEqual(started, {
    ok: true,
    nextStep: "code",
    phoneNumber: "+15555550199",
    verificationPending: true,
  });
  assert.deepEqual(fixture.calls.slice(0, 2), [
    ["create-sign-in", { identifier: "+15555550199" }],
    ["prepare-sign-in-code", { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" }],
  ]);

  const verified = await verifyClerkPhoneCode("sign-in", "123456", fixture.actions);
  assert.deepEqual(verified, { ok: true });
  assert.deepEqual(fixture.calls.slice(-2), [
    ["attempt-sign-in-code", { strategy: "phone_code", code: "123456" }],
    ["set-active", { session: "mock-session-id" }],
  ]);
  assert.equal(fixture.getActivationCalls(), 1);
});

test("sign-up explicitly prepares phone-code verification and requires verified complete result", async () => {
  const fixture = makeResources();
  const started = await beginClerkPhoneAuth("sign-up", "+44 20 7946 0958", fixture.actions);
  assert.deepEqual(started, {
    ok: true,
    nextStep: "code",
    phoneNumber: "+442079460958",
  });
  assert.deepEqual(fixture.calls.slice(0, 2), [
    ["create-sign-up", { phoneNumber: "+442079460958" }],
    ["prepare-sign-up-code", { strategy: "phone_code" }],
  ]);

  const verified = await verifyClerkPhoneCode("sign-up", "654321", fixture.actions);
  assert.deepEqual(verified, { ok: true });
  assert.deepEqual(fixture.calls.slice(-2), [
    ["attempt-sign-up-code", { code: "654321" }],
    ["set-active", { session: "mock-session-id" }],
  ]);
  assert.equal(fixture.getActivationCalls(), 1);
});

test("successful SMS preparation with a pending first factor enters the code step without activating a session", async () => {
  const fixture = makeResources({
    preparedSignInResult: {
      status: "needs_first_factor",
      createdSessionId: null,
      firstFactorVerification: { status: "unverified" },
    },
  });
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected network request");
  };
  try {
    const started = await beginClerkPhoneAuth("sign-in", "+15555550199", fixture.actions);

    assert.deepEqual(started, {
      ok: true,
      nextStep: "code",
      phoneNumber: "+15555550199",
      verificationPending: true,
    });
    assert.deepEqual(fixture.calls, [
      ["create-sign-in", { identifier: "+15555550199" }],
      ["prepare-sign-in-code", { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" }],
    ]);
    assert.equal(fixture.getActivationCalls(), 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("missing phone-code factors fail during preparation without opening code entry", async () => {
  const fixture = makeResources({ supportedFirstFactors: [{ strategy: "email_code" }] });
  const started = await beginClerkPhoneAuth("sign-in", "+15555550199", fixture.actions);

  assert.equal(started.ok, false);
  assert.equal(started.stage, "code-preparation");
  assert.match(started.message, /SMS sign-in isn’t available/i);
  assert.deepEqual(fixture.calls, [
    ["create-sign-in", { identifier: "+15555550199" }],
  ]);
});

test("missing and blank phone number IDs fail safely without preparing SMS", async () => {
  for (const supportedFirstFactors of [
    [{ strategy: "phone_code" }],
    [{ strategy: "phone_code", phoneNumberId: "" }],
    [{ strategy: "phone_code", phoneNumberId: "   " }],
  ]) {
    const fixture = makeResources({ supportedFirstFactors });
    const started = await beginClerkPhoneAuth("sign-in", "+15555550199", fixture.actions);

    assert.equal(started.ok, false);
    assert.equal(started.stage, "code-preparation");
    assert.deepEqual(fixture.calls, [
      ["create-sign-in", { identifier: "+15555550199" }],
    ]);
  }
});

test("invalid phone numbers and codes do not call Clerk resources", async () => {
  const fixture = makeResources();
  const start = await beginClerkPhoneAuth("sign-in", "12", fixture.actions);
  const verify = await verifyClerkPhoneCode("sign-in", "not-a-code", fixture.actions);
  assert.equal(start.ok, false);
  assert.equal(start.stage, "input");
  assert.equal(verify.ok, false);
  assert.deepEqual(fixture.calls, []);
});

test("existing Clerk accounts get a sign-in recovery message without echoing phone values", async () => {
  const fixture = makeResources({ createSignUpError: { errors: [{ code: "form_identifier_exists" }] } });
  const result = await beginClerkPhoneAuth("sign-up", "+15555550199", fixture.actions);
  assert.equal(result.ok, false);
  assert.equal(result.stage, "create");
  assert.match(result.message, /already has a Bluebird account\. Sign in instead/);
  assert.equal(result.message.includes("+15555550199"), false);
});

test("only Clerk's explicit account-not-found response starts sign-up and requests its code", async () => {
  const missingAccountFixture = makeResources({
    createSignInError: {
      status: 422,
      errors: [{ code: "form_identifier_not_found" }],
    },
  });
  const missingAccount = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    missingAccountFixture.actions,
  );
  assert.deepEqual(missingAccount, {
    ok: true,
    nextStep: "code",
    mode: "sign-up",
    phoneNumber: "+15555550199",
  });
  const fallbackVerified = await verifyClerkPhoneCode(
    missingAccount.mode,
    "654321",
    missingAccountFixture.actions,
  );
  assert.deepEqual(fallbackVerified, { ok: true });
  assert.deepEqual(missingAccountFixture.calls, [
    ["create-sign-in", { identifier: "+15555550199" }],
    ["create-sign-up", { phoneNumber: "+15555550199" }],
    ["prepare-sign-up-code", { strategy: "phone_code" }],
    ["attempt-sign-up-code", { code: "654321" }],
    ["set-active", { session: "mock-session-id" }],
  ]);

  const signupRateLimitFixture = makeResources({
    createSignInError: {
      errors: [{ code: "form_identifier_not_found" }],
    },
    prepareSignUpError: {
      status: 429,
      errors: [{ code: "verification_code_too_many_requests" }],
    },
  });
  const signupRateLimit = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    signupRateLimitFixture.actions,
  );
  assert.equal(signupRateLimit.ok, false);
  assert.equal(signupRateLimit.stage, "code-preparation");
  assert.match(signupRateLimit.message, /Too many verification attempts/i);
  assert.deepEqual(signupRateLimitFixture.calls.map(([name]) => name), [
    "create-sign-in",
    "create-sign-up",
    "prepare-sign-up-code",
  ]);

  const other422Fixture = makeResources({
    createSignInError: {
      status: 422,
      errors: [{ code: "unprocessable_entity" }],
    },
  });
  const other422 = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    other422Fixture.actions,
  );
  assert.equal(other422.ok, false);
  assert.match(other422.message, /couldn’t start sign-in/i);
  assert.doesNotMatch(other422.message, /No Bluebird account was found/);
  assert.deepEqual(other422Fixture.calls.map(([name]) => name), ["create-sign-in"]);

  const wrappedNotFoundFixture = makeResources({
    createSignInError: {
      status: 422,
      code: "api_response_error",
      errors: [{ code: "form_identifier_not_found" }],
    },
  });
  const wrappedNotFound = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    wrappedNotFoundFixture.actions,
  );
  assert.equal(wrappedNotFound.ok, true);
  assert.equal(wrappedNotFound.mode, "sign-up");

  const completedSignUpFixture = makeResources({
    createSignInError: {
      status: 422,
      code: "api_response_error",
      errors: [{ code: "form_identifier_not_found" }],
    },
    signUpCreateResult: {
      status: "complete",
      createdSessionId: "mock-session-id",
      verifications: { phoneNumber: { status: "unverified" } },
      preparePhoneNumberVerification: async () => {
        throw new Error("SMS preparation should not run");
      },
    },
  });
  const completedSignUp = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    completedSignUpFixture.actions,
  );
  assert.equal(completedSignUp.ok, false);
  assert.equal(completedSignUp.stage, "response");
  assert.match(completedSignUp.message, /couldn’t text that number/i);
  assert.equal(completedSignUp.message.includes("+15555550199"), false);
  assert.equal(completedSignUpFixture.getActivationCalls(), 0);
  // The unverified session is closed and no SMS is sent. One sign-in lookup
  // follows; with no account it keeps the original error.
  assert.deepEqual(completedSignUpFixture.calls.map(([name]) => name), [
    "create-sign-in",
    "create-sign-up",
    "sign-out",
    "create-sign-in",
  ]);

  // Re-registration after account deletion (first press): Clerk creates the
  // account on create without reporting a verified phone. The session is
  // closed, and the same press continues with one normal sign-in SMS.
  const recoveryOverrides = {
    createSignInError: {
      status: 422,
      code: "api_response_error",
      errors: [{ code: "form_identifier_not_found" }],
    },
    signUpCreateResult: {
      status: "complete",
      createdSessionId: "mock-session-id",
      verifications: { phoneNumber: { status: null } },
      preparePhoneNumberVerification: async () => {
        throw new Error("SMS preparation should not run");
      },
    },
  };
  const recoveryFixture = makeResources(recoveryOverrides);
  const recoveryActions = {
    ...recoveryFixture.actions,
    startSignUp: async (phoneNumber) => {
      try {
        return await recoveryFixture.actions.startSignUp(phoneNumber);
      } finally {
        // Clerk now has the account, so the next sign-in lookup finds it.
        recoveryOverrides.createSignInError = null;
      }
    },
  };
  const recovered = await beginClerkPhoneAuth("sign-in", "+15555550199", recoveryActions);
  assert.deepEqual(recovered, {
    ok: true,
    nextStep: "code",
    phoneNumber: "+15555550199",
    verificationPending: true,
  });
  assert.equal(recoveryFixture.getActivationCalls(), 0, "the unverified session is never activated");
  assert.deepEqual(recoveryFixture.calls.map(([name]) => name), [
    "create-sign-in",
    "create-sign-up",
    "sign-out",
    "create-sign-in",
    "prepare-sign-in-code",
  ]);
  assert.equal(
    recoveryFixture.calls.filter(([name]) => name.startsWith("prepare-")).length,
    1,
    "exactly one SMS is requested",
  );

  // A genuine Clerk error on the follow-up sign-in is reported, not hidden.
  const rateLimitedOverrides = {
    signUpCreateResult: recoveryOverrides.signUpCreateResult,
    createSignInError: { status: 422, code: "api_response_error", errors: [{ code: "form_identifier_not_found" }] },
  };
  const rateLimitedFixture = makeResources(rateLimitedOverrides);
  const rateLimited = await beginClerkPhoneAuth("sign-in", "+15555550199", {
    ...rateLimitedFixture.actions,
    startSignUp: async (phoneNumber) => {
      try {
        return await rateLimitedFixture.actions.startSignUp(phoneNumber);
      } finally {
        rateLimitedOverrides.createSignInError = { status: 429, errors: [{ code: "too_many_requests" }] };
      }
    },
  });
  assert.equal(rateLimited.ok, false);
  assert.doesNotMatch(rateLimited.message, /couldn’t text that number/i);
  assert.equal(rateLimitedFixture.calls.filter(([name]) => name.startsWith("prepare-")).length, 0);

  // Re-registration after account deletion: this client already verified the
  // phone, so Clerk completes the sign-up on create. Keep that session.
  const verifiedSignUpFixture = makeResources({
    createSignInError: {
      status: 422,
      code: "api_response_error",
      errors: [{ code: "form_identifier_not_found" }],
    },
    signUpCreateResult: {
      status: "complete",
      createdSessionId: "mock-session-id",
      verifications: { phoneNumber: { status: "verified" } },
      preparePhoneNumberVerification: async () => {
        throw new Error("SMS preparation should not run");
      },
    },
  });
  const verifiedSignUp = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    verifiedSignUpFixture.actions,
  );
  assert.deepEqual(verifiedSignUp, {
    ok: true,
    nextStep: "signed-in",
    mode: "sign-up",
    phoneNumber: "+15555550199",
  });
  assert.equal(verifiedSignUpFixture.getActivationCalls(), 1);
  assert.deepEqual(verifiedSignUpFixture.calls.map(([name]) => name), [
    "create-sign-in",
    "create-sign-up",
    "set-active",
  ]);

  const topLevelCodeFixture = makeResources({
    createSignInError: { status: 422, code: "form_identifier_not_found" },
  });
  const topLevelCode = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    topLevelCodeFixture.actions,
  );
  assert.equal(topLevelCode.ok, false);
  assert.deepEqual(topLevelCodeFixture.calls.map(([name]) => name), ["create-sign-in"]);
});

test("incorrect and expired codes are recoverable; resend and retry use mocked resources", async () => {
  const fixture = makeResources({
    signInAttempts: [
      { error: { errors: [{ code: "form_code_incorrect" }] } },
      { error: { errors: [{ code: "form_code_expired" }] } },
      { status: "complete", createdSessionId: "mock-session-id" },
    ],
  });
  const incorrect = await verifyClerkPhoneCode("sign-in", "111111", fixture.actions);
  assert.equal(incorrect.ok, false);
  assert.match(incorrect.message, /incorrect/);
  const resend = await resendClerkPhoneCode("sign-in", fixture.actions);
  assert.deepEqual(resend, { ok: true });
  const expired = await verifyClerkPhoneCode("sign-in", "222222", fixture.actions);
  assert.match(expired.message, /expired/);
  const retried = await verifyClerkPhoneCode("sign-in", "333333", fixture.actions);
  assert.deepEqual(retried, { ok: true });
  assert.equal(fixture.getActivationCalls(), 1);
});

test("network errors and Clerk verification-policy refusal do not activate sessions", async () => {
  const networkFixture = makeResources({ createSignInError: new TypeError("offline") });
  const networkResult = await beginClerkPhoneAuth("sign-in", "+15555550199", networkFixture.actions);
  assert.equal(networkResult.ok, false);
  assert.match(networkResult.message, /connection/);
  assert.equal(networkFixture.getActivationCalls(), 0);

  const outageFixture = makeResources({ prepareSignUpError: { status: 503 } });
  const outage = await beginClerkPhoneAuth("sign-up", "+15555550199", outageFixture.actions);
  assert.equal(outage.ok, false);
  assert.match(outage.message, /connection/);
  assert.equal(outageFixture.getActivationCalls(), 0);

  const refusedFixture = makeResources({ prepareSignUpError: { errors: [{ code: "strategy_not_enabled" }] } });
  const refused = await beginClerkPhoneAuth("sign-up", "+15555550199", refusedFixture.actions);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Phone verification isn’t available for sign-up/i);
  assert.equal(refusedFixture.getActivationCalls(), 0);
  assert.equal(refusedFixture.calls.some(([name]) => name === "attempt-sign-up-code"), false);
});

test("create, code-preparation, and verification failures report their lifecycle stage", async () => {
  const createFixture = makeResources({ createSignInError: { code: "clerk_api_error" } });
  const createFailure = await beginClerkPhoneAuth("sign-in", "+15555550199", createFixture.actions);
  assert.equal(createFailure.ok, false);
  assert.equal(createFailure.stage, "create");
  assert.match(createFailure.message, /couldn’t start sign-in/i);

  const prepareFixture = makeResources({ prepareSignInError: { code: "clerk_api_error" } });
  const prepareFailure = await beginClerkPhoneAuth("sign-in", "+15555550199", prepareFixture.actions);
  assert.equal(prepareFailure.ok, false);
  assert.equal(prepareFailure.stage, "code-preparation");
  assert.match(prepareFailure.message, /couldn’t send the verification code/i);

  const verifyFixture = makeResources({
    signInAttempts: [{ error: { code: "clerk_api_error" } }],
  });
  const verifyFailure = await verifyClerkPhoneCode("sign-in", "123456", verifyFixture.actions);
  assert.equal(verifyFailure.ok, false);
  assert.equal(verifyFailure.stage, "verification");
  assert.match(verifyFailure.message, /couldn’t be verified/i);
  assert.equal(createFixture.getActivationCalls(), 0);
  assert.equal(prepareFixture.getActivationCalls(), 0);
  assert.equal(verifyFixture.getActivationCalls(), 0);

  const unexpectedResponseFixture = makeResources({
    preparedSignInResult: {
      status: "needs_second_factor",
      createdSessionId: null,
      firstFactorVerification: { status: null },
    },
  });
  const unexpectedResponse = await beginClerkPhoneAuth(
    "sign-in",
    "+15555550199",
    unexpectedResponseFixture.actions,
  );
  assert.equal(unexpectedResponse.ok, false);
  assert.equal(unexpectedResponse.stage, "response");
  assert.match(unexpectedResponse.message, /couldn’t confirm that a code was sent/i);
  assert.equal(unexpectedResponseFixture.calls.some(([name]) => name === "attempt-sign-in-code"), false);
});

test("unverified and incomplete sign-up results stay signed out without sending SMS", async () => {
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected network request");
  };
  try {
    const unverifiedFixture = makeResources({
      signUpAttempts: [{
        status: "complete",
        createdSessionId: "mock-session-id",
        verifications: { phoneNumber: { status: "unverified" } },
      }],
    });
    const started = await beginClerkPhoneAuth(
      "sign-up",
      "+15555550199",
      unverifiedFixture.actions,
    );
    assert.equal(started.ok, true);
    const unverified = await verifyClerkPhoneCode("sign-up", "123456", unverifiedFixture.actions);
    assert.equal(unverified.ok, false);
    assert.match(unverified.message, /couldn’t verify this phone number/);
    assert.doesNotMatch(unverified.message, /Clerk|app owner/);
    assert.equal(unverifiedFixture.getActivationCalls(), 0);
    assert.deepEqual(unverifiedFixture.calls.map(([name]) => name), [
      "create-sign-up",
      "prepare-sign-up-code",
      "attempt-sign-up-code",
    ]);

    const incompleteFixture = makeResources({
      signUpAttempts: [{
        status: "missing_requirements",
        createdSessionId: "mock-session-id",
        verifications: { phoneNumber: { status: "verified" } },
      }],
    });
    const incomplete = await verifyClerkPhoneCode("sign-up", "123456", incompleteFixture.actions);
    assert.equal(incomplete.ok, false);
    assert.equal(incomplete.stage, "verification");
    assert.match(incomplete.message, /Creating your account needs details/);
    assert.doesNotMatch(incomplete.message, /Clerk|app owner/);
    assert.equal(incompleteFixture.getActivationCalls(), 0);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("failed session activation can be retried without exposing the session id", async () => {
  const fixture = makeResources({ setActiveError: new Error("mock activation failure") });
  const first = await verifyClerkPhoneCode("sign-in", "123456", fixture.actions);
  assert.equal(first.ok, false);
  assert.equal(first.stage, "session-activation");
  assert.match(first.message, /couldn’t finish signing you in/i);
  assert.equal(first.message.includes("mock-session-id"), false);
  const second = await verifyClerkPhoneCode("sign-in", "123456", fixture.actions);
  assert.deepEqual(second, { ok: true });
  assert.equal(fixture.getActivationCalls(), 2);
});

test("lifecycle tests only use injected Clerk resources and never call fetch", async () => {
  const fixture = makeResources();
  let fetchCalls = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("unexpected network request");
  };
  try {
    await beginClerkPhoneAuth("sign-in", "+15555550199", fixture.actions);
    await resendClerkPhoneCode("sign-in", fixture.actions);
    await verifyClerkPhoneCode("sign-in", "123456", fixture.actions);
    assert.deepEqual(
      fixture.calls.filter(([name]) => name === "prepare-sign-in-code" || name === "resend-sign-in-code"),
      [
        ["prepare-sign-in-code", { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" }],
        ["resend-sign-in-code", { strategy: "phone_code", phoneNumberId: "mock-phone-number-id" }],
      ],
    );

    const signUpFixture = makeResources();
    await beginClerkPhoneAuth("sign-up", "+380 99 000 00 00", signUpFixture.actions);
    await resendClerkPhoneCode("sign-up", signUpFixture.actions);
    const signUpVerified = await verifyClerkPhoneCode("sign-up", "654321", signUpFixture.actions);
    assert.deepEqual(signUpVerified, { ok: true });
    assert.deepEqual(signUpFixture.calls.map(([name]) => name), [
      "create-sign-up",
      "prepare-sign-up-code",
      "resend-sign-up-code",
      "attempt-sign-up-code",
      "set-active",
    ]);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("the UI action guard rejects duplicate button, keyboard, and resend events synchronously", async () => {
  let resolveRequest;
  let requestCalls = 0;
  const busyChanges = [];
  const guard = createClerkAuthActionGuard((action) => busyChanges.push(action));
  const firstRequest = guard.run("request", () => {
    requestCalls += 1;
    return new Promise((resolve) => { resolveRequest = resolve; });
  });

  const repeatedButtonPress = await guard.run("request", async () => {
    requestCalls += 1;
  });
  const keyboardSubmit = await guard.run("request", async () => {
    requestCalls += 1;
  });
  const resendWhilePending = await guard.run("resend", async () => {
    requestCalls += 1;
  });

  assert.deepEqual(repeatedButtonPress, { accepted: false });
  assert.deepEqual(keyboardSubmit, { accepted: false });
  assert.deepEqual(resendWhilePending, { accepted: false });
  assert.equal(requestCalls, 1);
  resolveRequest("prepared");
  assert.deepEqual(await firstRequest, { accepted: true, value: "prepared" });
  assert.deepEqual(busyChanges, ["request", null]);
  const nextRequest = await guard.run("request", async () => "next flow");
  assert.deepEqual(nextRequest, { accepted: true, value: "next flow" });
});

test("rate limits provide a wait message and safe Development diagnostics", async () => {
  const events = [];
  let requestCount = 0;
  const phoneNumber = "+15555550199";
  const verificationCode = "123456";
  const sensitiveToken = "mock-secret-token";
  const fixture = makeResources({
    prepareSignInError: {
      status: 429,
      retryAfter: 89,
      errors: [{
        code: "verification_code_too_many_requests",
        message: `${phoneNumber} ${verificationCode} ${sensitiveToken}`,
      }],
      response: { phoneNumber, verificationCode, token: sensitiveToken },
    },
    diagnostics: {
      nextRequestCount: () => ++requestCount,
      log: (event) => events.push(event),
    },
  });

  const result = await beginClerkPhoneAuth("sign-in", phoneNumber, fixture.actions);
  assert.equal(result.ok, false);
  assert.equal(result.stage, "code-preparation");
  assert.match(result.message, /Wait 2 minutes before trying again/);
  assert.match(result.message, /SMS can take a moment to arrive/);
  assert.equal(result.message.includes(phoneNumber), false);
  assert.equal(fixture.calls.filter(([name]) => name === "prepare-sign-in-code").length, 1);
  assert.deepEqual(events, [
    { stage: "create", flowRequestCount: 1, clerkStatus: "needs_first_factor", errorCode: null },
    {
      stage: "code-preparation",
      flowRequestCount: 2,
      clerkStatus: "http_429",
      errorCode: "verification_code_too_many_requests",
    },
  ]);
  const diagnosticsJson = JSON.stringify(events);
  for (const sensitiveValue of [phoneNumber, verificationCode, sensitiveToken, "response"]) {
    assert.equal(diagnosticsJson.includes(sensitiveValue), false);
  }

  const noDurationFixture = makeResources({
    prepareSignInError: { errors: [{ code: "too_many_requests" }] },
  });
  const noDuration = await beginClerkPhoneAuth(
    "sign-in",
    phoneNumber,
    noDurationFixture.actions,
  );
  assert.equal(noDuration.ok, false);
  assert.match(noDuration.message, /Wait a few minutes before requesting another code/);

  const statusOnlyFixture = makeResources({
    prepareSignInError: { status: 429, errors: [{ code: "request_throttled" }] },
  });
  const statusOnly = await beginClerkPhoneAuth(
    "sign-in",
    phoneNumber,
    statusOnlyFixture.actions,
  );
  assert.equal(statusOnly.ok, false);
  assert.match(statusOnly.message, /Too many verification attempts/i);
});

test("delayed SMS delivery does not block Clerk-confirmed code entry or treat delivery as acceptance", async () => {
  let smsArrived = false;
  let resolveSmsDelivery;
  const delayedSms = new Promise((resolve) => { resolveSmsDelivery = resolve; });
  const successFixture = makeResources({
    preparedSignInResult: {
      status: "needs_first_factor",
      createdSessionId: null,
      firstFactorVerification: { status: "unverified" },
    },
  });

  const started = await beginClerkPhoneAuth("sign-in", "+15555550199", successFixture.actions);
  assert.equal(started.ok, true);
  assert.equal(started.nextStep, "code");
  assert.equal(smsArrived, false);
  resolveSmsDelivery();
  await delayedSms.then(() => { smsArrived = true; });
  assert.equal(smsArrived, true);

  const rejectedFixture = makeResources({
    prepareSignInError: {
      errors: [{ code: "verification_code_too_many_requests" }],
    },
  });
  smsArrived = true;
  const rejected = await beginClerkPhoneAuth("sign-in", "+15555550199", rejectedFixture.actions);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.stage, "code-preparation");
  assert.equal(smsArrived, true);
  assert.equal(rejected.nextStep, undefined);
  assert.equal(rejectedFixture.calls.some(([name]) => name === "attempt-sign-in-code"), false);
});

test("the dedicated review number uses a password and every other number stays on SMS", async () => {
  const previous = process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER;
  process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER = "+1 (555) 555-0100";
  try {
    assert.equal(isAppReviewSignInPhone("5555550100"), true);
    assert.equal(isAppReviewSignInPhone("+15555550100"), true);
    assert.equal(isAppReviewSignInPhone("+44 20 7946 0958"), false);
    const regular = await beginClerkPhoneAuth("sign-in", "+15555550199", makeResources().actions);
    assert.equal(regular.ok, true);
    assert.equal(regular.nextStep, "code");
    const registration = await beginClerkPhoneAuth("sign-up", "+15555550199", makeResources().actions);
    assert.equal(registration.ok, true);
    assert.equal(registration.nextStep, "code");
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER;
    else process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER = previous;
  }
  assert.equal(isAppReviewSignInPhone("+15555550100"), false);
});

test("review password sign-in activates only a completed Clerk session", async () => {
  const previous = process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER;
  process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER = "+15555550100";
  const sessions = [];
  const calls = [];
  try {
    const incorrect = await signInWithAppReviewPassword(
      "+1 555 555 0100",
      "wrong-password",
      {
        create: async (params) => {
          calls.push(params.strategy);
          assert.equal(params.identifier, "+15555550100");
          assert.equal(typeof params.password, "string");
          throw { errors: [{ code: "form_password_incorrect" }] };
        },
      },
      async (sessionId) => { sessions.push(sessionId); },
    );
    assert.equal(incorrect.ok, false);
    assert.equal(sessions.length, 0);
    assert.match(incorrect.message, /still signed out/);
    assert.equal(JSON.stringify(incorrect).includes("wrong-password"), false);

    for (const status of ["needs_client_trust", "needs_second_factor", "needs_new_password"]) {
      const incomplete = await signInWithAppReviewPassword(
        "+15555550100",
        "review-password",
        { create: async () => ({ status, createdSessionId: "sess_should_not_activate" }) },
        async (sessionId) => { sessions.push(sessionId); },
      );
      assert.equal(incomplete.ok, false);
      assert.match(incomplete.message, /still signed out/);
    }
    assert.equal(sessions.length, 0);

    const signedIn = await signInWithAppReviewPassword(
      "+15555550100",
      "review-password",
      { create: async () => ({ status: "complete", createdSessionId: "sess_clerk" }) },
      async (sessionId) => { sessions.push(sessionId); },
    );
    assert.equal(signedIn.ok, true);
    assert.deepEqual(sessions, ["sess_clerk"]);
    assert.equal(calls.includes("password"), true);
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER;
    else process.env.EXPO_PUBLIC_APP_REVIEW_PHONE_NUMBER = previous;
  }

  const panel = readFileSync(new URL("../components/ClerkAuthPanel.tsx", import.meta.url), "utf8");
  const auth = readFileSync(new URL("../lib/clerkPhoneAuth.ts", import.meta.url), "utf8");
  assert.match(panel, /isAppReviewSignInPhone\(/);
  assert.match(panel, /signInWithAppReviewPassword\(/);
  assert.match(auth, /strategy: 'password'/);
  assert.match(panel, /testID="clerk-password-visibility"/);
  assert.match(panel, /testID="clerk-review-edit-phone"/);
  assert.match(panel, /colors\.foreground/);
  assert.doesNotMatch(panel, /console\.(log|info|debug|warn)\([^)]*password/);
  assert.doesNotMatch(auth, /console\.(log|info|debug|warn)\([^)]*password/);
  assert.doesNotMatch(panel, /EXPO_PUBLIC_APP_REVIEW_PASSWORD|password:\s*['"]/);
  assert.doesNotMatch(auth, /EXPO_PUBLIC_APP_REVIEW_PASSWORD|password:\s*['"]/);
});
