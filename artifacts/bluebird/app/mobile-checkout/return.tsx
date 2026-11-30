import React from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { parseMembershipMobileCheckoutReturnUrl } from '@/lib/membershipMobileHandoff';
import { useAuth } from '@/context/AuthContext';
import { isClerkHomeAvailable } from '@/lib/clerkMemberResolution';
import { CLERK_MEMBER_NAVIGATION_READINESS } from '@/lib/productionAuthState';

/**
 * Universal Link / deep-link landing for
 * https://bluebirdjets.com/mobile-checkout/return?activationAttemptId=…
 * Treats query params as navigation hints only; checkout refreshes membership.
 */
export default function MembershipMobileCheckoutReturnScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ activationAttemptId?: string | string[] }>();
  const raw = Array.isArray(params.activationAttemptId)
    ? params.activationAttemptId[0]
    : params.activationAttemptId;
  const hint = React.useMemo(() => {
    if (raw) {
      return parseMembershipMobileCheckoutReturnUrl(
        `https://bluebirdjets.com/mobile-checkout/return?activationAttemptId=${encodeURIComponent(raw)}`,
      ).activationAttemptId;
    }
    return null;
  }, [raw]);

  const { authMode, clerkMemberResolution } = useAuth();
  const resolutionPending = authMode === 'clerk'
    && (clerkMemberResolution.status === 'resolving' || clerkMemberResolution.status === 'not_checked');
  const homeReady = authMode !== 'clerk'
    || isClerkHomeAvailable(clerkMemberResolution, CLERK_MEMBER_NAVIGATION_READINESS);

  React.useEffect(() => {
    // A cold-start return arrives before member resolution finishes. Opening
    // checkout earlier would be redirected and lose the attempt hint.
    if (resolutionPending) return;
    if (authMode === 'clerk' && clerkMemberResolution.status === 'signed_out') {
      router.replace('/(clerk-auth)/sign-in' as any);
      return;
    }
    if (!homeReady) {
      router.replace('/(clerk-auth)/signed-in' as any);
      return;
    }
    router.replace({
      pathname: '/membership/checkout',
      params: hint ? { activationAttemptId: hint, resumed: '1' } : { resumed: '1' },
    });
  }, [hint, resolutionPending, homeReady, authMode, clerkMemberResolution.status]);

  return (
    <View style={[styles.screen, { backgroundColor: colors.offWhite }]} testID="membership-mobile-checkout-return">
      <ActivityIndicator color={colors.primary} />
      <Text style={[styles.body, { color: colors.textOnSurface }]}>
        Returning to membership checkout…
      </Text>
      <TouchableOpacity
        testID="membership-mobile-checkout-return-open"
        onPress={() => router.replace('/membership/checkout')}
      >
        <Text style={[styles.link, { color: colors.primary }]}>Open checkout</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  body: { fontFamily: 'Inter_400Regular', fontSize: 14, textAlign: 'center' },
  link: { fontFamily: 'Inter_600SemiBold', fontSize: 15 },
});
