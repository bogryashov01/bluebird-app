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
  const copy = phase === 'unavailable'
    ? membershipPaymentGateCopy(paymentConfig)
    : membershipPaymentPhaseCopy(phase);
  return (
    <View
      testID={phase === 'unavailable' ? 'membership-payment-unavailable' : `membership-payment-phase-${phase}`}
      style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <Text style={[styles.title, { color: colors.textOnSurface }]}>{copy.title}</Text>
      <Text style={[styles.body, { color: colors.mutedForegroundLight }]}>{copy.body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 16, padding: 16, gap: 6 },
  title: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 20 },
});
