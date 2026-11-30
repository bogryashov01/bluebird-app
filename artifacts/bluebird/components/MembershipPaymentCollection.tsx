import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useColors } from '@/hooks/useColors';
import {
  membershipPaymentPhaseCopy,
  type MembershipPaymentPhase,
} from '@/lib/membershipActivation';
import {
  membershipPaymentGateCopy,
  type MembershipPaymentConfig,
} from '@/lib/membershipCheckout';

/** Compact copy for a checkout the member closed without paying. */
export const MEMBERSHIP_CHECKOUT_CLOSED_COPY = 'No payment was made. You can try again.';

/** Phases that still need attention; they keep the full status card. */
const ATTENTION_PHASES: ReadonlySet<MembershipPaymentPhase> = new Set([
  'processing',
  'awaiting_confirmation',
  'unknown',
  'declined',
  'reconciliation_required',
]);

/**
 * Payment status / readiness surface for membership checkout.
 * Card entry uses system-browser handoff when mobileCheckout.enabled is true.
 * Never embeds an in-app card form or Collect.js surface.
 */
export function MembershipPaymentCollection({
  phase = 'unavailable',
  paymentConfig = null,
}: {
  phase?: MembershipPaymentPhase;
  paymentConfig?: MembershipPaymentConfig | null;
}) {
  const colors = useColors();
  if (phase === 'canceled') {
    return (
      <View
        testID="membership-payment-phase-canceled"
        accessibilityRole="text"
        style={[styles.compact, { backgroundColor: colors.muted }]}
      >
        <Text style={[styles.compactText, { color: colors.textOnSurface }]}>{MEMBERSHIP_CHECKOUT_CLOSED_COPY}</Text>
      </View>
    );
  }
  const copy = phase === 'unavailable'
    ? membershipPaymentGateCopy(paymentConfig)
    : membershipPaymentPhaseCopy(phase);
  const attention = ATTENTION_PHASES.has(phase);
  const accent = phase === 'confirmed'
    ? colors.success
    : phase === 'declined' || phase === 'reconciliation_required'
      ? colors.destructive
      : attention
        ? colors.coral
        : colors.border;
  return (
    <View
      testID={phase === 'unavailable' ? 'membership-payment-unavailable' : `membership-payment-phase-${phase}`}
      accessibilityLiveRegion="polite"
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border, borderLeftColor: accent }]}
    >
      <Text style={[styles.title, { color: colors.textOnSurface }]}>{copy.title}</Text>
      <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>{copy.body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderLeftWidth: 4, borderRadius: 16, padding: 16, gap: 6 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
  compact: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  compactText: { fontFamily: 'Inter_500Medium', fontSize: 14, lineHeight: 20, textAlign: 'center' },
});
