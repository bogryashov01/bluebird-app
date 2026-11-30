import {
  fetchProductionJson,
  type ReadRequestOptions,
} from './productionFlights';
import type { ProductionPlanAvailability } from './productionMembershipPlans';

export {
  buildMembershipActivationAttemptBody,
  clearMembershipActivationAttempts,
  interpretMembershipActivation,
  membershipChargeRetry,
  membershipPaymentPhaseCopy,
  parseMembershipActivationAttempt,
  pollAuthoritativeMembership,
  readMembershipActivationAttempt,
  rememberMembershipActivationAttempt,
} from './membershipActivation';

type CheckoutTier = 'base' | 'plus';

/**
 * Billing operations stay off until Easy Pay Direct tokenization and payment
 * confirmation are approved. This flag does not enable a payment bridge.
 */
export const MEMBERSHIP_BILLING_OPERATIONS_ENABLED = false;

export class MembershipBillingUnavailableError extends Error {
  readonly code = 'membership_billing_unavailable';

  constructor() {
    super('Membership billing is not available in this version.');
    this.name = 'MembershipBillingUnavailableError';
  }
}

export function assertMembershipBillingAvailable(): void {
  if (!MEMBERSHIP_BILLING_OPERATIONS_ENABLED) throw new MembershipBillingUnavailableError();
}

export interface MembershipCheckoutEntry {
  mode: 'purchase' | 'upgrade';
  title: string;
  label: string;
}

export interface MembershipCheckoutMembership {
  isMember: boolean;
  tier: 'base' | 'plus' | null;
  status?: 'active' | 'canceled' | 'expired' | 'pending_payment' | null;
}

/**
 * Purchase and upgrade entry points follow the confirmed membership and the
 * public plan catalog. A missing catalog does not invent availability.
 */
export function membershipFamilyOptionAvailable(texts: readonly string[]): boolean {
  return texts.some((text) => /\bfamily\b/i.test(text));
}

export function membershipCheckoutEntry(input: {
  membership: MembershipCheckoutMembership | null;
  availability: ProductionPlanAvailability | null;
}): MembershipCheckoutEntry | null {
  const availability = input.availability;
  if (!availability) return null;
  const membership = input.membership;
  if (!membership) return null;
  const status = membership.status ?? null;
  if (
    membership.isMember &&
    status === 'active' &&
    membership.tier === 'plus'
  ) return null;
  if (status === 'pending_payment') return null;
  if (
    membership.isMember &&
    status === 'active' &&
    membership.tier === 'base'
  ) {
    return {
      mode: 'upgrade',
      title: 'Move from Base to Plus',
      label: 'Review Plus upgrade',
    };
  }
  if (!availability.signupsEnabled) return null;
  if (
    !membership.isMember ||
    status === 'expired' ||
    status === 'canceled'
  ) {
    return {
      mode: 'purchase',
      title: 'Become a member',
      label: 'View membership plans',
    };
  }
  return null;
}

export function membershipCheckoutClosedMessage(input: {
  membership: MembershipCheckoutMembership | null;
  availability: ProductionPlanAvailability | null;
}): string | null {
  if (membershipCheckoutEntry(input)) return null;
  const membership = input.membership;
  const status = membership?.status ?? null;
  if (membership?.isMember && status === 'active' && membership.tier === 'plus') {
    return 'You already have an active Plus membership.';
  }
  if (status === 'pending_payment') {
    return 'Payment is still pending, so a new membership order is not available.';
  }
  if (input.availability && !input.availability.signupsEnabled) {
    return 'Membership signups are not available right now.';
  }
  return 'Membership purchases are not available for this account right now.';
}

export function buildMembershipPreviewPricingBody(data: {
  tier: CheckoutTier;
  inviteCode?: string;
  couponCode?: string;
  family?: boolean;
}): { tier: CheckoutTier; inviteCode?: string; couponCode?: string; family?: true } {
  if (!data || (data.tier !== 'base' && data.tier !== 'plus')) {
    throw new TypeError('membershipPricingPreview.tier');
  }
  const body: { tier: CheckoutTier; inviteCode?: string; couponCode?: string; family?: true } = {
    tier: data.tier,
  };
  const inviteCode = data.inviteCode?.trim().toUpperCase();
  if (inviteCode) {
    if (!/^BB-[A-Z0-9][A-Z0-9-]{1,31}$/.test(inviteCode)) {
      throw new TypeError('membershipPricingPreview.inviteCode');
    }
    body.inviteCode = inviteCode;
  }
  const couponCode = data.couponCode?.trim();
  if (couponCode) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(couponCode)) {
      throw new TypeError('membershipPricingPreview.couponCode');
    }
    body.couponCode = couponCode;
  }
  if (data.family === true) body.family = true;
  return body;
}

export function buildMembershipUpgradePreviewBody(): Record<string, never> {
  return {};
}

export interface MembershipCardSnapshot {
  brand: string;
  last4: string;
  expMonth: string;
  expYear: string;
  cardholderName: string;
}

export interface MembershipBillingAddress {
  line1: string;
  line2?: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

/** Token and display snapshot from a future approved tokenizer. No PAN or CVC. */
export interface MembershipPaymentToken {
  paymentToken: string;
  cardSnapshot: MembershipCardSnapshot;
  billingAddress: MembershipBillingAddress;
}

export interface MembershipPaymentTokenizer {
  collect(signal?: AbortSignal): Promise<MembershipPaymentToken>;
}

/**
 * Tokenizer stays closed until billing is approved and the backend confirms the
 * mobile EPD path. Collect.js in a WebView is not assumed supported.
 */
export function createMembershipPaymentTokenizer(
  config: MembershipPaymentConfig | null = null,
): MembershipPaymentTokenizer {
  return {
    async collect() {
      if (!membershipPaymentSubmitAllowed(config)) {
        throw new MembershipBillingUnavailableError();
      }
      throw new MembershipBillingUnavailableError();
    },
  };
}

/** Current membership terms version label. The activation request does not send versionId. */
export interface MembershipTermsAcceptance {
  accepted: true;
  version: string;
}

export interface MembershipActivationInput {
  tier: CheckoutTier;
  tosAcceptance: MembershipTermsAcceptance;
  billing: MembershipPaymentToken;
  inviteCode?: string;
  couponCode?: string;
  family?: boolean;
  autoRenew?: boolean;
  previewedFinalAmountCents?: number;
  previewedDiscountPercent?: number;
  activationAttemptId?: string;
}

export interface MembershipPaymentMethodInput {
  billing: MembershipPaymentToken;
}

function rejectRawCard(value: string, field: string): string {
  const compact = value.replace(/\s+/g, '');
  if (/^\d{12,19}$/.test(compact)) throw new TypeError(field);
  return value.trim();
}

function billingText(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new TypeError(field);
  const text = rejectRawCard(value, field);
  if (!text || text.length > max) throw new TypeError(field);
  return text;
}

export function buildMembershipBillingBody(billing: MembershipPaymentToken): {
  paymentToken: string;
  cardSnapshot: MembershipCardSnapshot;
  billingAddress: MembershipBillingAddress;
} {
  const paymentToken = billingText(billing?.paymentToken, 'membershipBilling.paymentToken', 512);
  const card = billing.cardSnapshot;
  const last4 = billingText(card?.last4, 'membershipBilling.last4', 4);
  if (!/^\d{4}$/.test(last4)) throw new TypeError('membershipBilling.last4');
  const expMonth = billingText(card.expMonth, 'membershipBilling.expMonth', 2);
  if (!/^(0?[1-9]|1[0-2])$/.test(expMonth)) throw new TypeError('membershipBilling.expMonth');
  const expYear = billingText(card.expYear, 'membershipBilling.expYear', 4);
  if (!/^\d{4}$/.test(expYear)) throw new TypeError('membershipBilling.expYear');
  const address = billing.billingAddress;
  const line2 = address?.line2 === undefined || address.line2 === ''
    ? undefined
    : billingText(address.line2, 'membershipBilling.line2', 120);
  return {
    paymentToken,
    cardSnapshot: {
      brand: billingText(card.brand, 'membershipBilling.brand', 32),
      last4,
      expMonth,
      expYear,
      cardholderName: billingText(card.cardholderName, 'membershipBilling.cardholderName', 80),
    },
    billingAddress: {
      line1: billingText(address?.line1, 'membershipBilling.line1', 120),
      ...(line2 ? { line2 } : {}),
      city: billingText(address?.city, 'membershipBilling.city', 80),
      region: billingText(address?.region, 'membershipBilling.region', 40),
      postalCode: billingText(address?.postalCode, 'membershipBilling.postalCode', 16),
      country: billingText(address?.country, 'membershipBilling.country', 2),
    },
  };
}

export function buildMembershipActivationBody(data: MembershipActivationInput): {
  tier: CheckoutTier;
  tosAcceptance: MembershipTermsAcceptance;
  billing: ReturnType<typeof buildMembershipBillingBody>;
  inviteCode?: string;
  couponCode?: string;
  family?: true;
  autoRenew?: boolean;
  previewedFinalAmountCents?: number;
  previewedDiscountPercent?: number;
  activationAttemptId?: string;
} {
  if (!data || (data.tier !== 'base' && data.tier !== 'plus')) {
    throw new TypeError('membershipActivation.tier');
  }
  const version = data.tosAcceptance?.version;
  if (data.tosAcceptance?.accepted !== true || typeof version !== 'string' || !version.trim()) {
    throw new TypeError('membershipActivation.tosVersion');
  }
  const activationAttemptId = data.activationAttemptId?.trim().toLowerCase();
  if (
    activationAttemptId &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(activationAttemptId)
  ) throw new TypeError('membershipActivation.activationAttemptId');
  const pricing = buildMembershipPreviewPricingBody({
    tier: data.tier,
    inviteCode: data.inviteCode,
    couponCode: data.couponCode,
    family: data.family,
  });
  const finalAmount = data.previewedFinalAmountCents;
  if (
    finalAmount !== undefined &&
    (typeof finalAmount !== 'number' || !Number.isSafeInteger(finalAmount) || finalAmount < 0)
  ) throw new TypeError('membershipActivation.previewedFinalAmountCents');
  const discount = data.previewedDiscountPercent;
  if (
    discount !== undefined &&
    (typeof discount !== 'number' || !Number.isSafeInteger(discount) || discount < 0 || discount > 100)
  ) throw new TypeError('membershipActivation.previewedDiscountPercent');
  if (data.autoRenew !== undefined && typeof data.autoRenew !== 'boolean') {
    throw new TypeError('membershipActivation.autoRenew');
  }
  return {
    tier: data.tier,
    tosAcceptance: { accepted: true, version: version.trim() },
    ...(activationAttemptId ? { activationAttemptId } : {}),
    billing: buildMembershipBillingBody(data.billing),
    ...(pricing.inviteCode ? { inviteCode: pricing.inviteCode } : {}),
    ...(pricing.couponCode ? { couponCode: pricing.couponCode } : {}),
    ...(pricing.family ? { family: true as const } : {}),
    ...(data.autoRenew === undefined ? {} : { autoRenew: data.autoRenew }),
    ...(finalAmount === undefined ? {} : { previewedFinalAmountCents: finalAmount }),
    ...(discount === undefined ? {} : { previewedDiscountPercent: discount }),
  };
}

export interface MembershipPriceLine {
  label: string;
  value: string;
}

export interface MembershipPricePresentation {
  payableLabel: string | null;
  lines: MembershipPriceLine[];
  warnings: string[];
  finalAmountCents: number | null;
  discountPercent: number | null;
  currency: string | null;
  incomplete: boolean;
}

function wholeCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  return value;
}

function formatMoney(cents: number, currency: string | null): string {
  if (!currency) return `${cents} cents`;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/**
 * Reads the quote returned by preview-pricing or upgrade-preview.
 * Amounts the server did not return are omitted. Currency is never assumed.
 */
export function presentMembershipPricePreview(
  value: Readonly<Record<string, unknown>>,
): MembershipPricePresentation {
  const currency = typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)
    ? value.currency
    : null;
  const finalAmountCents = wholeCents(value.finalAmountCents) ?? wholeCents(value.totalCents);
  const warnings = Array.isArray(value.warnings)
    ? value.warnings.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
  for (const key of ['inviteWarning', 'couponWarning'] as const) {
    const warning = value[key];
    if (typeof warning === 'string' && warning.trim()) warnings.push(warning.trim());
  }
  const lines: MembershipPriceLine[] = [];
  const discountCents = wholeCents(value.priceDiscountCents) ?? wholeCents(value.discountCents);
  if (discountCents !== null) lines.push({ label: 'Discount', value: formatMoney(discountCents, currency) });
  const unusedBaseCreditCents = wholeCents(value.unusedBaseCreditCents);
  if (unusedBaseCreditCents !== null) {
    lines.push({ label: 'Unused Base credit', value: formatMoney(unusedBaseCreditCents, currency) });
  }
  const familySurchargeCents = wholeCents(value.familySurchargeCents);
  if (familySurchargeCents !== null && familySurchargeCents > 0) {
    lines.push({ label: 'Family', value: formatMoney(familySurchargeCents, currency) });
  }
  const referralCreditCents = wholeCents(value.referralCreditAppliedCents) ?? wholeCents(value.referralCreditCents);
  if (referralCreditCents !== null) {
    lines.push({ label: 'Referral credit', value: formatMoney(referralCreditCents, currency) });
  }
  const discountPercent = wholeCents(value.discountPercent) ?? wholeCents(value.lastDiscountPercent);
  if (discountPercent !== null) lines.push({ label: 'Discount percent', value: `${discountPercent}%` });
  const term = typeof value.membershipTerm === 'string'
    ? value.membershipTerm
    : typeof value.term === 'string'
      ? value.term
      : null;
  if (term && term.trim()) lines.push({ label: 'Membership term', value: term.trim() });
  if (finalAmountCents === null) {
    warnings.push('Bluebird did not confirm the final amount.');
  }
  return {
    payableLabel: finalAmountCents === null ? null : formatMoney(finalAmountCents, currency),
    lines,
    warnings,
    finalAmountCents,
    discountPercent,
    currency,
    incomplete: finalAmountCents === null,
  };
}

/**
 * Term end shown with a quote. An upgrade keeps the existing membership
 * boundary (currentBaseExpirationDate, else the membership's
 * currentPeriodEnd). The upgrade preview's expirationDate describes a fresh
 * Plus term and is never shown as the upgrade's term end.
 */
export function membershipQuoteTermEnd(input: {
  mode: 'purchase' | 'upgrade';
  preview: Readonly<Record<string, unknown>>;
  currentPeriodEnd: string | null | undefined;
}): string | null {
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  if (input.mode === 'upgrade') {
    return text(input.preview.currentBaseExpirationDate) ?? text(input.currentPeriodEnd);
  }
  return text(input.preview.expirationDate);
}

/**
 * Display-only order summary rows. Discount and referral credit rows appear
 * only when the server returned a non-zero amount, and the discount percent
 * is folded into the Discount label. Amounts are shown exactly as quoted and
 * never recalculated; the payable total is rendered separately.
 */
export function membershipOrderSummaryLines(
  quote: Pick<MembershipPricePresentation, 'lines' | 'discountPercent'>,
): MembershipPriceLine[] {
  const isZero = (line: MembershipPriceLine) => !/[1-9]/.test(line.value);
  const percent = quote.discountPercent !== null && quote.discountPercent > 0 ? quote.discountPercent : null;
  const discountLine = quote.lines.find((line) => line.label === 'Discount' && !isZero(line)) ?? null;
  const rows: MembershipPriceLine[] = [];
  for (const line of quote.lines) {
    if (line.label === 'Discount percent') {
      if (!discountLine && percent !== null) rows.push({ label: 'Discount', value: `${percent}%` });
      continue;
    }
    if ((line.label === 'Discount' || line.label === 'Referral credit') && isZero(line)) continue;
    if (line.label === 'Discount' && percent !== null) {
      rows.push({ label: `Discount (${percent}%)`, value: line.value });
      continue;
    }
    rows.push(line);
  }
  return rows;
}

export function formatMembershipTermDate(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export interface MembershipTermsDocument {
  kind: 'membership';
  versionId: number | string;
  versionLabel: string;
  body: string;
  publishedAt: string | null;
}

export function parseActiveMembershipTerms(value: unknown): MembershipTermsDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('membershipTerms');
  }
  const record = value as Record<string, unknown>;
  if (record.kind !== 'membership') throw new TypeError('membershipTerms.kind');
  const versionId = record.versionId;
  if (typeof versionId === 'number') {
    if (!Number.isSafeInteger(versionId)) throw new TypeError('membershipTerms.versionId');
  } else if (typeof versionId !== 'string' || !versionId.trim()) {
    throw new TypeError('membershipTerms.versionId');
  }
  if (typeof record.versionLabel !== 'string' || !record.versionLabel.trim()) {
    throw new TypeError('membershipTerms.versionLabel');
  }
  if (typeof record.body !== 'string' || !record.body.trim()) throw new TypeError('membershipTerms.body');
  return {
    kind: 'membership',
    versionId: typeof versionId === 'string' ? versionId.trim() : versionId,
    versionLabel: record.versionLabel.trim(),
    body: record.body,
    publishedAt: typeof record.publishedAt === 'string' ? record.publishedAt : null,
  };
}

export async function fetchActiveMembershipTerms(
  options: ReadRequestOptions = {},
): Promise<MembershipTermsDocument> {
  return parseActiveMembershipTerms(await fetchProductionJson('/tos/active/membership', options));
}

export interface MembershipMobileCheckoutGate {
  enabled: boolean;
  code: string | null;
}

export interface MembershipPaymentConfig {
  provider: 'epd' | 'manual';
  /** Optional in the Task #1901 contract; browser handoff does not use it. */
  collectJsUrl: string | null;
  /** Optional in the Task #1901 contract; browser handoff does not use it. */
  tokenizationKey: string | null;
  mobileCheckout: MembershipMobileCheckoutGate;
}

export function parseMembershipMobileCheckoutGate(value: unknown): MembershipMobileCheckoutGate {
  if (value === undefined) {
    return { enabled: false, code: 'epd_mobile_path_unconfirmed' };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('membershipPaymentConfig.mobileCheckout');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.enabled !== 'boolean') {
    throw new TypeError('membershipPaymentConfig.mobileCheckout.enabled');
  }
  if (record.code !== undefined && record.code !== null && typeof record.code !== 'string') {
    throw new TypeError('membershipPaymentConfig.mobileCheckout.code');
  }
  const code = typeof record.code === 'string' && record.code.trim()
    ? record.code.trim()
    : null;
  return { enabled: record.enabled, code };
}

export function parseMembershipPaymentConfig(value: unknown): MembershipPaymentConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('membershipPaymentConfig');
  }
  const record = value as Record<string, unknown>;
  if (record.provider !== 'epd' && record.provider !== 'manual') {
    throw new TypeError('membershipPaymentConfig.provider');
  }
  // collectJsUrl and tokenizationKey are optional and nullable in the Task
  // #1901 contract. Only a well-formed value is kept.
  const collectJsUrl = typeof record.collectJsUrl === 'string' && record.collectJsUrl.startsWith('https://')
    ? record.collectJsUrl
    : null;
  const tokenizationKey = typeof record.tokenizationKey === 'string' && record.tokenizationKey.trim()
    ? record.tokenizationKey.trim()
    : null;
  return {
    provider: record.provider,
    collectJsUrl,
    tokenizationKey,
    mobileCheckout: parseMembershipMobileCheckoutGate(record.mobileCheckout),
  };
}

/** Public payment-config may be read for readiness. It does not enable charging. */
export function isMembershipMobileCheckoutEnabled(
  config: MembershipPaymentConfig | null | undefined,
): boolean {
  return config?.mobileCheckout.enabled === true;
}

/**
 * In-app card tokenization stays behind the local flag. Browser handoff uses
 * `membershipMobileHandoffAllowed` / `mobileCheckout.enabled` instead.
 */
export function membershipPaymentSubmitAllowed(
  config: MembershipPaymentConfig | null | undefined,
): boolean {
  return MEMBERSHIP_BILLING_OPERATIONS_ENABLED && isMembershipMobileCheckoutEnabled(config);
}

/**
 * Mobile membership payment uses a system-browser handoff when the backend gate
 * is open. Embedded Collect.js WebViews are not used.
 */
export type MembershipPaymentIntegrationPath =
  | 'unavailable_mobile_gate'
  | 'ready_for_browser_handoff'
  | 'unavailable_billing_flag';

export function membershipPaymentIntegrationPath(
  config: MembershipPaymentConfig | null | undefined,
): MembershipPaymentIntegrationPath {
  if (!config) return 'unavailable_billing_flag';
  if (!isMembershipMobileCheckoutEnabled(config)) return 'unavailable_mobile_gate';
  return 'ready_for_browser_handoff';
}

export function membershipPaymentGateCopy(
  config: MembershipPaymentConfig | null | undefined,
): { title: string; body: string } {
  const path = membershipPaymentIntegrationPath(config);
  if (path === 'unavailable_mobile_gate') {
    const code = config?.mobileCheckout.code ?? 'epd_mobile_path_unconfirmed';
    let body = 'Card payment isn’t available for mobile checkout yet. No payment will be submitted.';
    if (code === 'epd_mobile_path_unconfirmed') {
      body = 'Mobile card payment isn’t confirmed by Bluebird yet. No payment will be submitted.';
    } else if (code === 'production_epd_required' || code === 'mobile_checkout_disabled') {
      // Task #1901 gate codes. The server switch alone decides availability.
      body = 'Mobile checkout isn’t available right now. No payment will be submitted.';
    } else if (code === 'epd_pricing_unverified') {
      // Code reported by the backend deployed before Task #1901.
      body = 'Membership pricing isn’t verified for mobile checkout yet. No payment will be submitted.';
    }
    return { title: 'Payment', body };
  }
  if (path === 'ready_for_browser_handoff') {
    return {
      title: 'Payment',
      body: 'Continue in the Bluebird website to enter your card securely. Bluebird never opens an in-app card form.',
    };
  }
  return {
    title: 'Payment',
    body: 'Card payment isn’t available in this version. No payment will be submitted.',
  };
}

/**
 * Public Collect.js configuration. Reading it does not enable billing and does
 * not expose a tokenizer. Token values from the response must not be logged.
 */
export async function fetchMembershipPaymentConfig(
  options: ReadRequestOptions = {},
): Promise<MembershipPaymentConfig> {
  return parseMembershipPaymentConfig(await fetchProductionJson('/membership/payment-config', options));
}

export function membershipCheckoutErrorMessage(error: unknown): string {
  if (error instanceof MembershipBillingUnavailableError) return error.message;
  if (error instanceof TypeError) return 'Check the invite or coupon code and try again.';
  const typed = error as { code?: string; status?: number };
  if (typed?.code === 'network' || typed?.code === 'timeout') {
    return 'Bluebird couldn’t reach the membership service. Please try again.';
  }
  if (typed?.code === 'session_expired' || typed?.status === 401) {
    return 'Your session expired. Sign in again to review membership pricing.';
  }
  const serverCode = (error as { serverCode?: string | null })?.serverCode;
  if (serverCode === 'not_a_member' || serverCode === 'not_active' || serverCode === 'already_plus') {
    return 'This membership can’t be upgraded right now.';
  }
  return 'Bluebird couldn’t confirm this membership price. Please try again.';
}

export function membershipTermsAcceptance(
  document: MembershipTermsDocument,
  acceptedVersionLabel: string | null,
): MembershipTermsAcceptance | null {
  if (!acceptedVersionLabel || acceptedVersionLabel !== document.versionLabel.trim()) return null;
  return { accepted: true, version: document.versionLabel.trim() };
}
