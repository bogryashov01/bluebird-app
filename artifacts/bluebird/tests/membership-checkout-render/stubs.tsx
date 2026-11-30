// Boundary stubs for the checkout render harness. Each export replaces one
// module imported directly by app/membership/checkout.tsx.
import React from 'react';
import { View, Text } from 'react-native';

declare global {
  interface Window {
    __checkoutCalls: Record<string, number>;
  }
}

window.__checkoutCalls = { getMe: 0, getMembership: 0, getMembershipActivationAttempt: 0 };
const count = (name: string) => {
  window.__checkoutCalls[name] = (window.__checkoutCalls[name] ?? 0) + 1;
};

// expo-router
export const router = { push() {}, replace() {}, back() {} };
const params = { mode: 'upgrade' };
export function useLocalSearchParams() {
  return params;
}

// react-native-safe-area-context
export function useSafeAreaInsets() {
  return { top: 0, bottom: 0, left: 0, right: 0 };
}

// @/context/AuthContext
const auth = { authMode: 'clerk', demoMode: false };
export function useAuth() {
  return auth;
}

// @/hooks/useColors
const colors = new Proxy({}, { get: () => '#123456' });
export function useColors() {
  return colors;
}

// @/hooks/useProductionMembershipPlans
const plan = (tier: string, name: string, priceLabel: string) => ({
  tier,
  name,
  priceUsd: 0,
  cadence: 'year',
  priceLabel,
  cadenceLabel: '/ year',
  tagline: '',
  highlight: false,
  includedSkipTheLinePasses: null,
  skipTheLineUnlimited: null,
  includedInternationalPasses: null,
  internationalUnlimited: null,
});
const plansQuery = {
  data: {
    plans: [plan('base', 'Base', '$3,995'), plan('plus', 'Plus', '$9,995')],
    features: [],
    cardFeatures: {},
    availability: { signupsEnabled: true, charterEnabled: false, buyNowEnabled: false },
  },
  isLoading: false,
  isError: false,
  refetch: async () => undefined,
};
export function useProductionMembershipPlans() {
  return plansQuery;
}

// @/components/MembershipPaymentCollection
export function MembershipPaymentCollection({ phase }: { phase: string }) {
  return (
    <View testID="membership-payment-collection">
      <Text>{`payment-phase:${phase}`}</Text>
    </View>
  );
}

// @/lib/dormantClerkIntegration. A new snapshot object on each call, like a
// context value that changes identity between renders.
export function useClerkAuthSnapshot() {
  return {
    isLoaded: true,
    isSignedIn: true,
    userId: 'user_render_loop_test',
    getToken: async () => 'mock-only-token',
  };
}

// @/lib/mainBluebirdApiConfig. Like the real resolver, every call returns a
// new object. A screen that depends on its identity re-renders forever.
export function getMainBluebirdApiConfigurationOrNull() {
  return {
    environment: 'production',
    apiBaseUrl: 'https://bluebirdjets.com/api',
    clerkPublishableKey: 'pk_live_test',
  };
}

// @/lib/mainBluebirdApi
const baseMembership = {
  isMember: true,
  tier: 'base',
  status: 'active',
  paymentStatus: 'succeeded',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: '2027-11-02T00:00:00.000Z',
  recentEvents: [],
};
export function createMainBluebirdApiIntegration() {
  return {
    authenticated: {
      async getMe() {
        count('getMe');
        return { isAuthenticated: true, isMember: true, memberTier: 'base' };
      },
      async getMembership() {
        count('getMembership');
        return baseMembership;
      },
      async getMembershipActivationAttempt() {
        count('getMembershipActivationAttempt');
        throw new Error('no attempt');
      },
    },
  };
}
