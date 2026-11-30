import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  MEMBERSHIP_BILLING_OPERATIONS_ENABLED,
  buildMembershipActivationBody,
  createMembershipPaymentTokenizer,
  clearMembershipActivationAttempts,
  interpretMembershipActivation,
  isMembershipMobileCheckoutEnabled,
  membershipChargeRetry,
  membershipCheckoutClosedMessage,
  membershipCheckoutEntry,
  membershipFamilyOptionAvailable,
  membershipPaymentGateCopy,
  membershipQuoteTermEnd,
  membershipPaymentIntegrationPath,
  membershipPaymentSubmitAllowed,
  membershipTermsAcceptance,
  parseActiveMembershipTerms,
  parseMembershipActivationAttempt,
  parseMembershipPaymentConfig,
  pollAuthoritativeMembership,
  presentMembershipPricePreview,
  readMembershipActivationAttempt,
  rememberMembershipActivationAttempt,
  membershipOrderSummaryLines,
} from "../scripts/.membership-checkout.test.mjs";
import {
  MembershipMobileHandoffUnavailableError,
  MembershipMobileHandoffUrlError,
  buildMembershipMobileHandoffBody,
  clearPersistedMembershipActivationAttempt,
  isValidMembershipHandoffUrl,
  loadPersistedMembershipActivationAttempt,
  membershipMobileCheckoutAssociatedDomainRequirement,
  membershipMobileHandoffAllowed,
  openMembershipMobileHandoffBrowser,
  parseMembershipMobileCheckoutReturnUrl,
  parseMembershipMobileHandoffResponse,
  persistMembershipActivationAttempt,
  resolveMembershipHandoffPhase,
} from "../scripts/.membership-mobile-handoff.test.mjs";

const projectRoot = resolve(import.meta.dirname, "..");

test("server pricing is shown from returned fields without inventing currency", () => {
  const quoted = presentMembershipPricePreview({
    currency: "USD",
    finalAmountCents: 250000,
    discountCents: 50000,
    unusedBaseCreditCents: 10000,
    referralCreditCents: 2500,
    discountPercent: 15,
    membershipTerm: "Annual",
    warnings: ["Price expires when the quote changes."],
  });
  assert.equal(quoted.payableLabel, "$2,500.00");
  assert.equal(quoted.finalAmountCents, 250000);
  assert.equal(quoted.currency, "USD");
  assert.deepEqual(quoted.lines.map((line) => line.label), [
    "Discount",
    "Unused Base credit",
    "Referral credit",
    "Discount percent",
    "Membership term",
  ]);
  assert.deepEqual(quoted.warnings, ["Price expires when the quote changes."]);
  assert.equal(quoted.incomplete, false);

  const legacy = presentMembershipPricePreview({ totalCents: 125000, discountCents: 50000 });
  assert.equal(legacy.payableLabel, "125000 cents");
  assert.equal(legacy.currency, null);
  assert.equal(legacy.lines[0].value, "50000 cents");
});

test("checkout entry follows confirmed membership and catalog availability", () => {
  const open = { signupsEnabled: true, charterEnabled: true, buyNowEnabled: true };
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: false, tier: null, status: null },
    availability: open,
  }).mode, "purchase");
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: true, tier: "base", status: "active" },
    availability: { ...open, signupsEnabled: false },
  }).mode, "upgrade");
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: true, tier: "plus", status: "active" },
    availability: open,
  }), null);
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: false, tier: null, status: null },
    availability: { ...open, buyNowEnabled: false },
  }).mode, "purchase");
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: false, tier: null, status: null },
    availability: { ...open, signupsEnabled: false, buyNowEnabled: true },
  }), null);
  assert.equal(membershipCheckoutEntry({
    membership: { isMember: true, tier: "base", status: "pending_payment" },
    availability: open,
  }), null);
  assert.equal(membershipCheckoutClosedMessage({
    membership: { isMember: true, tier: "base", status: "active" },
    availability: { ...open, buyNowEnabled: false },
  }), null);
  assert.equal(membershipCheckoutClosedMessage({
    membership: { isMember: false, tier: null, status: null },
    availability: { ...open, signupsEnabled: false },
  }), "Membership signups are not available right now.");
  assert.equal(membershipFamilyOptionAvailable(["Family membership"]), true);
  assert.equal(membershipFamilyOptionAvailable(["Priority queue"]), false);
});

test("activation payload accepts a token snapshot and rejects raw card numbers", () => {
  const billing = {
    paymentToken: "tok_test_token",
    cardSnapshot: {
      brand: "visa",
      last4: "4242",
      expMonth: "01",
      expYear: "2028",
      cardholderName: "Member",
    },
    billingAddress: {
      line1: "1 Main St",
      city: "Naples",
      region: "FL",
      postalCode: "34102",
      country: "US",
    },
  };
  const body = buildMembershipActivationBody({
    tier: "plus",
    tosAcceptance: { accepted: true, version: "v-test" },
    billing,
    activationAttemptId: "123E4567-E89B-42D3-A456-426614174000",
    autoRenew: true,
    previewedFinalAmountCents: 250000,
    previewedDiscountPercent: 15,
  });
  assert.deepEqual(body.tosAcceptance, { accepted: true, version: "v-test" });
  assert.equal(body.activationAttemptId, "123e4567-e89b-42d3-a456-426614174000");
  assert.equal(Object.hasOwn(body.tosAcceptance, "versionId"), false);
  assert.equal(body.billing.paymentToken, "tok_test_token");
  assert.equal(body.billing.cardSnapshot.last4, "4242");
  assert.equal(Object.hasOwn(body.billing, "number"), false);
  assert.equal(Object.hasOwn(body.billing, "cvc"), false);
  assert.throws(
    () => buildMembershipActivationBody({
      tier: "plus",
      tosAcceptance: { accepted: true, version: "v-test" },
      billing: { ...billing, paymentToken: "4242424242424242" },
    }),
    TypeError,
  );
  const terms = parseActiveMembershipTerms({
    kind: "membership",
    versionId: 4,
    versionLabel: "2026",
    body: "Membership terms",
    publishedAt: null,
  });
  assert.equal(terms.versionId, 4);
  assert.deepEqual(membershipTermsAcceptance(terms, "2026"), { accepted: true, version: "2026" });
  assert.equal(membershipTermsAcceptance(terms, "v-next"), null);
  assert.throws(() => parseActiveMembershipTerms({ ...terms, kind: "flight_policy" }), TypeError);
});

test("activation attempts stay account-scoped and membership confirmation is authoritative", async () => {
  clearMembershipActivationAttempts();
  const attempt = parseMembershipActivationAttempt({
    attemptId: "123E4567-E89B-42D3-A456-426614174000",
    status: "created",
  });
  assert.equal(attempt.status, "created");
  rememberMembershipActivationAttempt({
    clerkUserId: "account-a",
    attemptId: attempt.attemptId,
    targetTier: "plus",
    operation: "upgrade",
    status: attempt.status,
  });
  assert.equal(readMembershipActivationAttempt("account-b"), null);
  assert.equal(readMembershipActivationAttempt("account-a").attemptId, attempt.attemptId);
  assert.equal(Object.hasOwn(readMembershipActivationAttempt("account-a"), "paymentToken"), false);

  const pending = {
    isMember: false,
    tier: "base",
    status: "pending_payment",
    paymentStatus: "pending",
  };
  assert.equal(interpretMembershipActivation({
    snapshot: pending,
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "awaiting_payment",
  }), "awaiting_confirmation");
  assert.equal(interpretMembershipActivation({
    snapshot: { isMember: true, tier: "base", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "succeeded",
  }), "awaiting_confirmation");
  assert.equal(interpretMembershipActivation({
    snapshot: { isMember: true, tier: "plus", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "succeeded",
  }), "confirmed");
  assert.equal(interpretMembershipActivation({
    snapshot: pending,
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "failed",
  }), "declined");
  assert.equal(interpretMembershipActivation({
    snapshot: { isMember: true, tier: "base", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "reconciliation_required",
  }), "reconciliation_required");

  assert.deepEqual(membershipChargeRetry({
    phase: "unknown",
    paymentDetailsChanged: true,
    membershipReadSucceeded: false,
  }), { reuseAttemptId: true, createNewAttempt: false, submitCharge: false });
  assert.deepEqual(membershipChargeRetry({
    phase: "declined",
    paymentDetailsChanged: true,
    membershipReadSucceeded: true,
  }), { reuseAttemptId: false, createNewAttempt: true, submitCharge: false });
  assert.deepEqual(membershipChargeRetry({
    phase: "declined",
    paymentDetailsChanged: false,
    membershipReadSucceeded: true,
  }), { reuseAttemptId: false, createNewAttempt: false, submitCharge: false });

  let reads = 0;
  const polled = await pollAuthoritativeMembership({
    signal: new AbortController().signal,
    delays: [0],
    sleep: async () => {},
    read: async () => {
      reads += 1;
      if (reads === 1) return pending;
      return { isMember: true, tier: "plus", status: "active", paymentStatus: "succeeded" };
    },
    interpret: (snapshot) => interpretMembershipActivation({
      snapshot,
      targetTier: "plus",
      operation: "upgrade",
      attemptStatus: "processing",
    }),
  });
  assert.equal(polled.phase, "confirmed");
  assert.equal(polled.reads, 2);

  const controller = new AbortController();
  controller.abort();
  const cancelled = await pollAuthoritativeMembership({
    signal: controller.signal,
    read: async () => {
      throw new Error("membership was read after cancellation");
    },
    interpret: () => "confirmed",
    sleep: async () => {},
  });
  assert.equal(cancelled.phase, "unknown");
  assert.equal(cancelled.reads, 0);

  let failedReads = 0;
  const ambiguous = await pollAuthoritativeMembership({
    signal: new AbortController().signal,
    delays: [0, 0, 0],
    sleep: async () => {},
    read: async () => {
      failedReads += 1;
      throw new Error("network");
    },
    interpret: () => "confirmed",
  });
  assert.equal(ambiguous.phase, "unknown");
  assert.equal(failedReads, 1);
  clearMembershipActivationAttempts();
  assert.equal(readMembershipActivationAttempt("account-a"), null);
});

test("payment collection stays disabled while the mobile checkout gate is respected", async () => {
  assert.equal(MEMBERSHIP_BILLING_OPERATIONS_ENABLED, false);
  await assert.rejects(() => createMembershipPaymentTokenizer().collect(), /not available/i);
  const gated = parseMembershipPaymentConfig({
    provider: "epd",
    collectJsUrl: "https://secure.easypaydirectgateway.com/token/Collect.js",
    tokenizationKey: "public-tokenization-key",
    mobileCheckout: { enabled: false, code: "epd_mobile_path_unconfirmed" },
  });
  assert.equal(isMembershipMobileCheckoutEnabled(gated), false);
  assert.equal(membershipMobileHandoffAllowed(gated), false);
  assert.equal(membershipPaymentSubmitAllowed(gated), false);
  assert.equal(membershipPaymentIntegrationPath(gated), "unavailable_mobile_gate");
  assert.match(membershipPaymentGateCopy(gated).body, /isn’t confirmed by Bluebird yet/i);
  assert.equal(membershipPaymentIntegrationPath(null), "unavailable_billing_flag");
  const pricingUnverified = parseMembershipPaymentConfig({
    provider: "epd",
    collectJsUrl: "https://secure.easypaydirectgateway.com/token/Collect.js",
    tokenizationKey: "public-tokenization-key",
    mobileCheckout: { enabled: false, code: "epd_pricing_unverified" },
  });
  assert.equal(membershipMobileHandoffAllowed(pricingUnverified), false);
  assert.match(membershipPaymentGateCopy(pricingUnverified).body, /pricing isn’t verified/i);
  const missingGate = parseMembershipPaymentConfig({
    provider: "epd",
    collectJsUrl: "https://secure.easypaydirectgateway.com/token/Collect.js",
    tokenizationKey: "public-tokenization-key",
  });
  assert.equal(missingGate.mobileCheckout.enabled, false);
  assert.equal(missingGate.mobileCheckout.code, "epd_mobile_path_unconfirmed");
  await assert.rejects(
    () => createMembershipPaymentTokenizer(gated).collect(),
    /not available/i,
  );
  const enabled = parseMembershipPaymentConfig({
    provider: "epd",
    collectJsUrl: "https://secure.easypaydirectgateway.com/token/Collect.js",
    tokenizationKey: "public-tokenization-key",
    mobileCheckout: { enabled: true, code: null },
  });
  assert.equal(membershipMobileHandoffAllowed(enabled), true);
  assert.equal(membershipPaymentSubmitAllowed(enabled), false);
  assert.equal(membershipPaymentIntegrationPath(enabled), "ready_for_browser_handoff");
  assert.match(membershipPaymentGateCopy(enabled).body, /Bluebird website/i);
});

test("mobile browser handoff validates bodies, URLs, return links, and attempt recovery", async () => {
  const body = buildMembershipMobileHandoffBody({
    tier: "base",
    inviteCode: null,
    couponCode: null,
    family: false,
    autoRenew: true,
    previewedFinalAmountCents: 399500,
    previewedDiscountPercent: 0,
    tosAcceptance: { accepted: true, version: "2026.03" },
  });
  assert.deepEqual(body, {
    tier: "base",
    inviteCode: null,
    couponCode: null,
    family: false,
    autoRenew: true,
    previewedFinalAmountCents: 399500,
    previewedDiscountPercent: 0,
    tosAcceptance: { accepted: true, version: "2026.03" },
  });
  assert.throws(
    () => buildMembershipMobileHandoffBody({
      tier: "plus",
      previewedFinalAmountCents: 100,
      tosAcceptance: { accepted: false, version: "2026.03" },
    }),
    TypeError,
  );

  const handoffUrl = "https://bluebirdjets.com/mobile-checkout/pay#one-time-secret";
  assert.equal(isValidMembershipHandoffUrl(handoffUrl), true);
  assert.equal(isValidMembershipHandoffUrl("http://bluebirdjets.com/mobile-checkout/pay"), false);
  assert.equal(isValidMembershipHandoffUrl("https://evil.example/mobile-checkout/pay"), false);
  assert.equal(isValidMembershipHandoffUrl("https://user:pass@bluebirdjets.com/mobile-checkout/pay"), false);

  const parsed = parseMembershipMobileHandoffResponse({
    handoffUrl,
    activationAttemptId: "123E4567-E89B-42D3-A456-426614174000",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(parsed.activationAttemptId, "123e4567-e89b-42d3-a456-426614174000");
  assert.equal(parsed.handoffUrl.includes("#one-time-secret"), true);
  assert.throws(
    () => parseMembershipMobileHandoffResponse({
      handoffUrl: "https://evil.example/mobile-checkout/pay",
      activationAttemptId: "123e4567-e89b-42d3-a456-426614174000",
      expiresAt: "2030-01-01T00:00:00.000Z",
    }),
    MembershipMobileHandoffUrlError,
  );

  assert.deepEqual(
    parseMembershipMobileCheckoutReturnUrl(
      "https://bluebirdjets.com/mobile-checkout/return?activationAttemptId=123E4567-E89B-42D3-A456-426614174000",
    ),
    { activationAttemptId: "123e4567-e89b-42d3-a456-426614174000" },
  );
  assert.deepEqual(
    parseMembershipMobileCheckoutReturnUrl("https://bluebirdjets.com/join/abc"),
    { activationAttemptId: null },
  );

  const openedUrls = [];
  assert.equal(
    await openMembershipMobileHandoffBrowser(handoffUrl, async (url) => {
      openedUrls.push(url);
    }),
    "opened",
  );
  assert.deepEqual(openedUrls, [handoffUrl]);

  await clearPersistedMembershipActivationAttempt();
  await persistMembershipActivationAttempt({
    clerkUserId: "account-a",
    attemptId: "123e4567-e89b-42d3-a456-426614174000",
    targetTier: "plus",
    operation: "upgrade",
    status: "awaiting_payment",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal((await loadPersistedMembershipActivationAttempt("account-b")), null);
  assert.equal(
    (await loadPersistedMembershipActivationAttempt("account-a")).attemptId,
    "123e4567-e89b-42d3-a456-426614174000",
  );

  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: true, tier: "base", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "succeeded",
  }), "awaiting_confirmation");
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: true, tier: "plus", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "succeeded",
  }), "confirmed");
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: false, tier: null, status: "pending_payment", paymentStatus: "pending" },
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "awaiting_payment",
    cancelledByUser: true,
  }), "unknown");
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: false, tier: null, status: null, paymentStatus: "failed" },
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "failed",
  }), "declined");

  // Task #1901: awaiting_payment is not a guaranteed pre-submission state.
  // Closing the browser keeps the attempt unresolved and blocks a new payment.
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: false, tier: null, status: null, paymentStatus: "none" },
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "awaiting_payment",
    cancelledByUser: true,
  }), "unknown");
  // A failed payment on the membership never overrides an unresolved attempt.
  for (const attemptStatus of ["awaiting_payment", "processing", "provider_succeeded"]) {
    assert.notEqual(resolveMembershipHandoffPhase({
      snapshot: { isMember: false, tier: null, status: null, paymentStatus: "failed" },
      targetTier: "base",
      operation: "purchase",
      attemptStatus,
      cancelledByUser: true,
    }), "declined");
  }
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: false, tier: null, status: null, paymentStatus: "failed" },
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "reconciliation_required",
    cancelledByUser: true,
  }), "reconciliation_required");
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: true, tier: "base", status: "active", paymentStatus: "succeeded" },
    targetTier: "plus",
    operation: "upgrade",
    attemptStatus: "created",
    cancelledByUser: true,
  }), "canceled");
  // A charge in flight after the browser closes is never treated as canceled.
  for (const attemptStatus of ["processing", "provider_succeeded", "succeeded", "completed"]) {
    assert.equal(resolveMembershipHandoffPhase({
      snapshot: { isMember: false, tier: null, status: null, paymentStatus: "none" },
      targetTier: "base",
      operation: "purchase",
      attemptStatus,
      cancelledByUser: true,
    }), "unknown");
  }
  // Browser still open: an unpaid attempt is awaiting payment, not canceled.
  assert.equal(resolveMembershipHandoffPhase({
    snapshot: { isMember: false, tier: null, status: null, paymentStatus: "none" },
    targetTier: "base",
    operation: "purchase",
    attemptStatus: "awaiting_payment",
  }), "awaiting_confirmation");
  assert.deepEqual(
    membershipChargeRetry({ phase: "canceled", paymentDetailsChanged: false, membershipReadSucceeded: true }),
    { reuseAttemptId: false, createNewAttempt: true, submitCharge: false },
  );

  const domains = membershipMobileCheckoutAssociatedDomainRequirement();
  assert.equal(domains.associatedDomain, "applinks:bluebirdjets.com");
  assert.match(domains.aasaPath, /apple-app-site-association/);
  assert.equal(domains.returnPath, "/mobile-checkout/return");

  await clearPersistedMembershipActivationAttempt();
  assert.equal(MembershipMobileHandoffUnavailableError.name, "MembershipMobileHandoffUnavailableError");
});

test("checkout screens use browser handoff and never embed card WebViews", () => {
  const checkout = readFileSync(resolve(projectRoot, "app/membership/checkout.tsx"), "utf8");
  const payment = readFileSync(resolve(projectRoot, "components/MembershipPaymentCollection.tsx"), "utf8");
  const membership = readFileSync(resolve(projectRoot, "app/(tabs)/membership/index.tsx"), "utf8");
  const paymentFlag = readFileSync(resolve(projectRoot, "lib/membershipPaymentMethod.ts"), "utf8");
  const activation = readFileSync(resolve(projectRoot, "lib/membershipActivation.ts"), "utf8");
  const returnScreen = readFileSync(resolve(projectRoot, "app/mobile-checkout/return.tsx"), "utf8");
  const appConfig = readFileSync(resolve(projectRoot, "app.json"), "utf8");
  const layout = readFileSync(resolve(projectRoot, "app/_layout.tsx"), "utf8");
  const auth = readFileSync(resolve(projectRoot, "context/AuthContext.tsx"), "utf8");
  assert.match(checkout, /previewMembershipPricing/);
  assert.match(checkout, /previewMembershipUpgrade/);
  assert.match(checkout, /fetchActiveMembershipTerms/);
  assert.match(checkout, /fetchMembershipPaymentConfig/);
  assert.match(checkout, /createMembershipMobileCheckoutHandoff/);
  assert.match(checkout, /openMembershipMobileHandoffBrowser/);
  assert.match(checkout, /getMembershipActivationAttempt/);
  assert.match(checkout, /MembershipPaymentCollection/);
  assert.doesNotMatch(checkout, /activateMembership|createMembershipActivationAttempt|replaceMembershipPaymentMethod|cancelMembership\(|resumeMembership|react-native-webview|WebView/);
  assert.match(returnScreen, /parseMembershipMobileCheckoutReturnUrl/);
  assert.match(returnScreen, /membership\/checkout/);
  assert.match(layout, /mobile-checkout\/return/);
  assert.match(appConfig, /applinks:bluebirdjets\.com/);
  assert.match(auth, /clearPersistedMembershipActivationAttempt/);
  assert.match(payment, /membershipPaymentPhaseCopy|membershipPaymentGateCopy/);
  assert.match(activation, /Processing payment/);
  assert.match(activation, /Awaiting payment confirmation/);
  assert.match(activation, /Payment confirmed/);
  assert.match(activation, /Payment declined/);
  assert.match(activation, /Payment status unknown/);
  assert.match(activation, /Reconciliation required/);
  assert.doesNotMatch(activation, /paymentToken/);
  assert.doesNotMatch(payment, /TextInput|react-native-webview|WebView/);
  assert.match(membership, /membership-checkout-entry/);
  assert.doesNotMatch(membership, /design\.upgrade/);
  assert.match(paymentFlag, /MEMBERSHIP_PAYMENT_METHOD_READ_VERIFIED = false/);
});

test("browser checkout return, duplicate protection, and membership refresh are wired", () => {
  const checkout = readFileSync(resolve(projectRoot, "app/membership/checkout.tsx"), "utf8");
  const returnScreen = readFileSync(resolve(projectRoot, "app/mobile-checkout/return.tsx"), "utf8");
  const auth = readFileSync(resolve(projectRoot, "context/AuthContext.tsx"), "utf8");
  const membershipTab = readFileSync(resolve(projectRoot, "app/(tabs)/membership/index.tsx"), "utf8");
  const dashboard = readFileSync(resolve(projectRoot, "lib/membershipDashboardRead.ts"), "utf8");

  // A new checkout starts only from unavailable, declined, or canceled; a
  // price review never clears an in-flight phase.
  assert.match(checkout, /NEW_CHECKOUT_PHASES[^\n]*\['unavailable', 'declined', 'canceled'\]/);
  assert.match(checkout, /&& NEW_CHECKOUT_PHASES\.has\(paymentPhase\);/);
  assert.doesNotMatch(checkout, /setPaymentConfig\(config\);\s*setPaymentPhase\('unavailable'\)/);
  assert.match(checkout, /handoffLock\.current = true;/);
  assert.match(checkout, /\|\| handoffLock\.current\s*\n\s*\|\| !NEW_CHECKOUT_PHASES\.has\(paymentPhase\)/);
  // After the browser closes the server is re-read; no new attempt is created.
  assert.match(checkout, /RETURN_REFRESH_DELAYS_MS/);
  assert.match(checkout, /\(resolved === 'canceled' \|\| resolved === 'declined'\) && !attemptReadFromServer\s*\?\s*'unknown'\s*:\s*resolved/);
  // Renewal is the member's explicit choice; an upgrade starts opted out.
  assert.doesNotMatch(checkout, /autoRenew: true/);
  assert.match(checkout, /setAutoRenew\(mode === 'purchase'\)/);
  assert.match(checkout, /^\s*autoRenew,$/m);
  // HTTP 409 membership_price_changed drops the quote and the consent.
  assert.match(checkout, /membershipHandoffRequiresNewQuote\(error\)[\s\S]{0,200}setQuote\(null\)[\s\S]{0,80}setAcceptedVersion\(null\)/);
  assert.equal((checkout.match(/createMembershipMobileCheckoutHandoff\(/g) ?? []).length, 1);
  // A confirmed attempt is cleared and the Membership tab re-reads.
  assert.match(checkout, /phase === 'confirmed'[\s\S]{0,300}clearPersistedMembershipActivationAttempt\(\)[\s\S]{0,120}notifyDashboardMembershipChanged\(\)/);
  assert.match(dashboard, /export function notifyDashboardMembershipChanged\(\): void \{\s*clearDashboardMembershipCache\(\);/);
  assert.match(membershipTab, /subscribeDashboardMembershipChanged\(\(\) => \{\s*setClerkMembershipAttempt/);

  // The return screen waits for member resolution before opening checkout.
  assert.match(returnScreen, /if \(resolutionPending\) return;/);
  assert.match(returnScreen, /'resolving'[\s\S]*'not_checked'/);

  // Launch does not count as an account change for the persisted attempt.
  assert.match(auth, /if \(previousClerkIdentity\.current !== undefined\) \{\s*void clearPersistedMembershipActivationAttempt\(\);/);
});


test("Task #1901 contract: gate codes, optional Collect.js fields, attempt read, autoRenew, upgrade term", () => {
  // Enabled and disabled responses from the updated backend (no Collect.js fields).
  const enabled = parseMembershipPaymentConfig({ provider: "epd", mobileCheckout: { enabled: true, code: null } });
  assert.equal(membershipMobileHandoffAllowed(enabled), true);
  assert.equal(enabled.collectJsUrl, null);
  assert.equal(enabled.tokenizationKey, null);
  assert.equal(membershipPaymentSubmitAllowed(enabled), false);
  for (const code of ["mobile_checkout_disabled", "production_epd_required"]) {
    const disabled = parseMembershipPaymentConfig({ provider: "epd", mobileCheckout: { enabled: false, code } });
    assert.equal(membershipMobileHandoffAllowed(disabled), false);
    assert.match(membershipPaymentGateCopy(disabled).body, /isn’t available right now/);
  }
  const manual = parseMembershipPaymentConfig({ provider: "manual", collectJsUrl: null, tokenizationKey: null, mobileCheckout: { enabled: false, code: "production_epd_required" } });
  assert.equal(membershipMobileHandoffAllowed(manual), false);
  // The backend deployed before Task #1901 still works.
  const legacy = parseMembershipPaymentConfig({
    provider: "epd",
    collectJsUrl: "https://secure.easypaydirectgateway.com/token/Collect.js",
    tokenizationKey: "public-tokenization-key",
    mobileCheckout: { enabled: false, code: "epd_pricing_unverified" },
  });
  assert.equal(membershipMobileHandoffAllowed(legacy), false);
  // The server flag alone opens checkout; the client never forces it.
  assert.equal(membershipMobileHandoffAllowed(parseMembershipPaymentConfig({ provider: "epd", mobileCheckout: { enabled: false, code: null } })), false);

  // GET /membership/activation-attempt/{id} returns activationAttemptId.
  assert.deepEqual(parseMembershipActivationAttempt({
    activationAttemptId: "00000000-0000-4000-8000-000000000000",
    status: "awaiting_payment",
    failureCode: null,
  }), { attemptId: "00000000-0000-4000-8000-000000000000", status: "awaiting_payment" });
  assert.equal(parseMembershipActivationAttempt({ attemptId: "00000000-0000-4000-8000-000000000000", status: "created" }).status, "created");

  // autoRenew is sent only as an explicit choice.
  const base = {
    tier: "plus",
    previewedFinalAmountCents: 412300,
    previewedDiscountPercent: 0,
    tosAcceptance: { accepted: true, version: "2026.03" },
  };
  assert.equal("autoRenew" in buildMembershipMobileHandoffBody(base), false);
  assert.equal(buildMembershipMobileHandoffBody({ ...base, autoRenew: false }).autoRenew, false);
  assert.equal(buildMembershipMobileHandoffBody({ ...base, autoRenew: true }).autoRenew, true);

  // Upgrade keeps the existing boundary; the preview's fresh-term date is not used.
  const upgradePreview = {
    tier: "plus",
    basePlanAmountCents: 999500,
    discountPercent: 0,
    unusedBaseCreditCents: 120000,
    finalAmountCents: 412300,
    currency: "USD",
    termDays: 365,
    expirationDate: "2027-11-30T00:00:00.000Z",
    currentBaseExpirationDate: "2027-01-15T00:00:00.000Z",
  };
  assert.equal(membershipQuoteTermEnd({ mode: "upgrade", preview: upgradePreview, currentPeriodEnd: null }), "2027-01-15T00:00:00.000Z");
  assert.equal(membershipQuoteTermEnd({
    mode: "upgrade",
    preview: { ...upgradePreview, currentBaseExpirationDate: null },
    currentPeriodEnd: "2027-01-14T00:00:00.000Z",
  }), "2027-01-14T00:00:00.000Z");
  assert.equal(membershipQuoteTermEnd({ mode: "upgrade", preview: { ...upgradePreview, currentBaseExpirationDate: null }, currentPeriodEnd: null }), null);
  assert.equal(membershipQuoteTermEnd({ mode: "purchase", preview: upgradePreview, currentPeriodEnd: null }), "2027-11-30T00:00:00.000Z");
  const upgradeQuote = presentMembershipPricePreview(upgradePreview);
  assert.equal(upgradeQuote.finalAmountCents, 412300);
  assert.equal(upgradeQuote.payableLabel, "$4,123.00");

  // Pricing preview field names from the contract; the server total is used as-is.
  const purchaseQuote = presentMembershipPricePreview({
    tier: "plus",
    baseAmountCents: 999500,
    discountPercent: 10,
    priceDiscountCents: 99950,
    priceDiscountKind: "percent",
    referralCreditAppliedCents: 5000,
    finalAmountCents: 894550,
    currency: "USD",
    couponWarning: "Coupon expired.",
    familyUnlock: false,
  });
  assert.equal(purchaseQuote.finalAmountCents, 894550);
  assert.deepEqual(purchaseQuote.lines.find((line) => line.label === "Discount"), { label: "Discount", value: "$999.50" });
  assert.deepEqual(purchaseQuote.lines.find((line) => line.label === "Referral credit"), { label: "Referral credit", value: "$50.00" });
  assert.ok(purchaseQuote.warnings.includes("Coupon expired."));
});


test("expired and canceled former members get purchase checkout", () => {
  const availability = { signupsEnabled: true, charterEnabled: false, buyNowEnabled: false };
  for (const status of ["expired", "canceled"]) {
    assert.equal(membershipCheckoutEntry({ membership: { isMember: false, tier: null, status }, availability })?.mode, "purchase");
    assert.equal(membershipCheckoutEntry({ membership: { isMember: false, tier: "base", status }, availability })?.mode, "purchase");
  }
  // The payment gate only controls payment; the entry stays visible while it is closed.
  assert.equal(membershipCheckoutEntry({ membership: { isMember: false, tier: null, status: null }, availability })?.mode, "purchase");
});

test("an unreadable 2xx handoff response blocks a new checkout because an attempt may exist", () => {
  const source = readFileSync(resolve(projectRoot, "app/membership/checkout.tsx"), "utf8");
  // The handoff status is captured so a parse failure after 2xx is not treated as "nothing created".
  assert.match(source, /onResponseStatus: \(status\) => \{ handoffHttpStatus = status; \}/);
  assert.ok(source.includes("const unreadableAcceptedResponse = !attemptCreated && isSuccessfulHttpStatus(handoffHttpStatus);"));
  assert.ok(source.includes("const next = attemptCreated || unreadableAcceptedResponse ? 'unknown' : 'unavailable';"));
  assert.ok(source.includes("MEMBERSHIP_HANDOFF_UNREADABLE_RESPONSE_MESSAGE"));
  // 'unknown' is not a phase that offers a new checkout.
  assert.match(source, /NEW_CHECKOUT_PHASES[^=]*= new Set\(\['unavailable', 'declined', 'canceled'\]\)/);
  // The Development log carries status and codes only, never the checkout URL.
  const log = source.slice(source.indexOf("console.warn('[membership-handoff] failed'"));
  const logBody = log.slice(0, log.indexOf("});"));
  assert.doesNotMatch(logBody, /handoffUrl|url/i);
});

// Production backend contract: https://bluebirdjets.com/mobile-checkout#handoff=ONE_TIME_CODE
const productionHandoffResponse = {
  handoffUrl: "https://bluebirdjets.com/mobile-checkout#handoff=SYNTHETIC_ONE_TIME_CODE",
  activationAttemptId: "123e4567-e89b-42d3-a456-426614174000",
  expiresAt: "2026-11-30T20:39:46.560Z",
};

test("the Production handoff URL with the exact /mobile-checkout path and a #handoff fragment is accepted and opened", async () => {
  assert.equal(isValidMembershipHandoffUrl(productionHandoffResponse.handoffUrl), true);
  assert.equal(isValidMembershipHandoffUrl("https://bluebirdjets.com/mobile-checkout"), true);
  assert.equal(isValidMembershipHandoffUrl("https://bluebirdjets.com/mobile-checkout/"), true);

  const parsed = parseMembershipMobileHandoffResponse(productionHandoffResponse);
  assert.deepEqual(parsed, productionHandoffResponse, "the fragment and expiresAt are preserved unchanged");

  const opened = [];
  assert.equal(await openMembershipMobileHandoffBrowser(parsed.handoffUrl, async (url) => { opened.push(url); }), "opened");
  assert.deepEqual(opened, [productionHandoffResponse.handoffUrl]);
});

test("handoff URL validation still rejects lookalike paths, other hosts, http, and credentials", async () => {
  for (const url of [
    "https://bluebirdjets.com/mobile-checkoutx#handoff=X",
    "https://bluebirdjets.com/mobile-checkout-evil#handoff=X",
    "https://bluebirdjets.com/mobile#handoff=X",
    "https://bluebirdjets.com/#handoff=X",
    "https://www.bluebirdjets.com/mobile-checkout#handoff=X",
    "https://bluebirdjets.com.evil.example/mobile-checkout#handoff=X",
    "https://evil.example/mobile-checkout#handoff=X",
    "http://bluebirdjets.com/mobile-checkout#handoff=X",
    "https://user:pass@bluebirdjets.com/mobile-checkout#handoff=X",
    "bluebird://mobile-checkout#handoff=X",
    "not a url",
  ]) {
    assert.equal(isValidMembershipHandoffUrl(url), false, url);
    assert.throws(
      () => parseMembershipMobileHandoffResponse({ ...productionHandoffResponse, handoffUrl: url }),
      MembershipMobileHandoffUrlError,
      url,
    );
  }
  const opened = [];
  await assert.rejects(
    openMembershipMobileHandoffBrowser("https://evil.example/mobile-checkout#handoff=X", async (url) => { opened.push(url); }),
    MembershipMobileHandoffUrlError,
  );
  assert.deepEqual(opened, []);
});

test("order summary hides zero discount and referral rows and never recalculates amounts", () => {
  const lines = (entries) => entries.map(([label, value]) => ({ label, value }));
  assert.deepEqual(
    membershipOrderSummaryLines({
      lines: lines([["Discount", "$0.00"], ["Referral credit", "$0.00"], ["Discount percent", "0%"], ["Membership term", "1 year"]]),
      discountPercent: 0,
    }),
    lines([["Membership term", "1 year"]]),
  );
  assert.deepEqual(
    membershipOrderSummaryLines({
      lines: lines([["Discount", "$399.50"], ["Family", "$1,000.00"], ["Referral credit", "$250.00"], ["Discount percent", "10%"]]),
      discountPercent: 10,
    }),
    lines([["Discount (10%)", "$399.50"], ["Family", "$1,000.00"], ["Referral credit", "$250.00"]]),
  );
  // A percent without an amount line is still shown once.
  assert.deepEqual(
    membershipOrderSummaryLines({ lines: lines([["Discount percent", "15%"]]), discountPercent: 15 }),
    lines([["Discount", "15%"]]),
  );
  // Upgrade credit and amounts without a currency pass through unchanged.
  assert.deepEqual(
    membershipOrderSummaryLines({ lines: lines([["Unused Base credit", "$1,200.00"], ["Discount", "0 cents"]]), discountPercent: null }),
    lines([["Unused Base credit", "$1,200.00"]]),
  );
});

test("checkout UI: automatic quote, always-visible consent and CTA, terms sheet, secure note, status only when relevant", () => {
  const checkout = readFileSync(resolve(projectRoot, "app/membership/checkout.tsx"), "utf8");
  const payment = readFileSync(resolve(projectRoot, "components/MembershipPaymentCollection.tsx"), "utf8");

  // No manual price step: the quote loads automatically from pricing inputs only.
  assert.doesNotMatch(checkout, /Review price/);
  assert.match(checkout, /\}, \[readyClerkUserId, mode, quoteTier, inviteCode, couponCode, family, quoteRefreshKey, configuration\]\);/);
  assert.match(checkout, /void reviewPriceRef\.current\(\);/);
  assert.match(checkout, /codesChanged \? QUOTE_CODE_DEBOUNCE_MS : 0/);
  // Stale responses are still dropped by request id.
  assert.match(checkout, /if \(quoteRequest\.current !== requestId \|\| currentClerkUserId\.current !== requestedClerkUserId\) return;\s*setQuote\(presentMembershipPricePreview\(preview\)\)/);
  // A new quote clears consent; a price change refetches and needs consent again.
  assert.match(checkout, /setQuote\(null\);\s*setQuoteError\(null\);\s*setAcceptedVersion\(null\);\s*setHandoffError\(null\);\s*try \{/);
  assert.match(checkout, /setAcceptedVersion\(null\);\s*\/\/ Fetch the new price[^\n]*\n\s*setQuoteRefreshKey/);
  // Loading skeleton and compact error with Retry.
  assert.match(checkout, /testID="membership-checkout-quote-loading"/);
  assert.match(checkout, /label="Retry"[\s\S]{0,200}testID="membership-checkout-quote-retry"/);

  // One primary action, always shown, disabled until every handoff condition holds.
  assert.equal((checkout.match(/<PrimaryAction\b/g) ?? []).length, 1);
  assert.match(checkout, /'Continue to payment'/);
  assert.match(checkout, /\{mode \? \(\s*<View style=\{styles\.ctaBlock\}>/);
  assert.match(checkout, /disabled=\{!handoffReady \|\| handoffBusy\}/);
  assert.match(checkout, /&& !!membershipTermsAcceptance\(terms, acceptedVersion\)/);
  assert.match(checkout, /Secure payment on bluebirdjets\.com/);

  // Terms: always-visible explicit checkbox, usable only with loaded terms and a quote.
  assert.match(checkout, /testID="membership-checkout-accept-terms"\s*accessibilityRole="checkbox"\s*accessibilityState=\{\{ checked: accepted, disabled: !terms \|\| !quote \}\}/);
  assert.match(checkout, /setAcceptedVersion\(accepted \? null : terms\.versionLabel\.trim\(\)\)/);
  assert.match(checkout, /<Modal[\s\S]{0,200}presentationStyle="pageSheet"/);
  assert.match(checkout, /testID="membership-checkout-terms-sheet"/);
  assert.doesNotMatch(checkout, /styles\.terms\b|nestedScrollEnabled/);

  // Order summary uses the display-only helper; the total is prominent.
  assert.match(checkout, /membershipOrderSummaryLines\(quote\)/);
  assert.match(checkout, /styles\.total\b/);

  // Refresh payment status appears only for pending or unresolved payments.
  assert.match(checkout, /const paymentNeedsAttention = PENDING_PAYMENT_PHASES\.has\(paymentPhase\)\s*\|\| paymentPhase === 'reconciliation_required'\s*\|\| membership\?\.status === 'pending_payment';/);
  for (const match of checkout.matchAll(/testID="membership-checkout-refresh-status"/g)) {
    const before = checkout.slice(Math.max(0, match.index - 200), match.index);
    assert.match(before, /paymentNeedsAttention && refreshStatus/);
  }
  // Unresolved warnings are never hidden.
  assert.match(checkout, /const showPaymentStatus = paymentPhase !== 'unavailable'/);

  // Redundant navigation removed; the stack header provides Back.
  assert.doesNotMatch(checkout, /membership-checkout-back|router\.back\(\)/);

  // Checkout closed is one compact line; pending and unresolved states keep the full card.
  assert.match(payment, /'No payment was made\. You can try again\.'/);
  assert.match(payment, /if \(phase === 'canceled'\)/);
  assert.match(payment, /'processing',\s*'awaiting_confirmation',\s*'unknown',\s*'declined',\s*'reconciliation_required'/);
});
