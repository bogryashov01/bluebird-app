// Boundary stubs for the checkout render harness. Each export replaces one
// module imported directly by app/membership/checkout.tsx.
import React from 'react';
import { View, Text } from 'react-native';

declare global {
  interface Window {
    __checkoutCalls: Record<string, number>;
    __navigations: string[];
    __checkoutScenario?: { mode: 'upgrade' | 'purchase'; tier?: 'base' | 'plus' };
  }
}
window.__navigations = [];
const scenario = window.__checkoutScenario ?? { mode: 'upgrade' };

window.__checkoutCalls = { getMe: 0, getMembership: 0, getMembershipActivationAttempt: 0 };
const count = (name: string) => {
  window.__checkoutCalls[name] = (window.__checkoutCalls[name] ?? 0) + 1;
};

// expo-router
// Records every navigation so tests can prove the screen never leaves on its own.
const record = (method: string) => (target?: unknown) => {
  window.__navigations.push(`${method}:${typeof target === 'string' ? target : JSON.stringify(target ?? null)}`);
};
export const router = {
  push: record('push'),
  replace: record('replace'),
  back: record('back'),
  navigate: record('navigate'),
  dismiss: record('dismiss'),
  canGoBack: () => true,
};
const params = scenario.mode === 'purchase'
  ? { mode: 'purchase', ...(scenario.tier ? { tier: scenario.tier } : {}) }
  : { mode: 'upgrade' };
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
const colors = new Proxy({}, { get: (_target, key) => (key === 'primary' ? '#0000ff' : '#123456') });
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
const baseMembership = scenario.mode === 'purchase' ? {
  // Expired former member (Production shape): purchase checkout.
  isMember: false,
  tier: 'base',
  status: 'expired',
  paymentStatus: 'none',
  cancelAtPeriodEnd: false,
  currentPeriodEnd: '2026-11-29T00:00:00.000Z',
  recentEvents: [],
} : {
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
        // /api/me can still report the last tier after expiry.
        return { isAuthenticated: true, isMember: true, memberTier: 'base' };
      },
      async getMembership() {
        count('getMembership');
        return baseMembership;
      },
      async getMembershipActivationAttempt(attemptId: string) {
        count('getMembershipActivationAttempt');
        // A seeded attempt the server still reports as created (nothing paid).
        if (attemptId === '00000000-0000-4000-8000-000000000000') return { attemptId, status: 'created' };
        throw new Error('no attempt');
      },
    },
  };
}
