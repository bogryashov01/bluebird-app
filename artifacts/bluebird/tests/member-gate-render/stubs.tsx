// Boundary stubs for tests/member-gate-render.spec.mjs.
import React from 'react';
import { View, Text } from 'react-native';

declare global {
  interface Window { __access: string; __navigations: string[]; __protectedMounts: number }
}
window.__navigations = [];
window.__protectedMounts = 0;

export const router = {
  push(target: unknown) { window.__navigations.push(typeof target === 'string' ? target : JSON.stringify(target)); },
  replace() {},
  back() {},
  canGoBack() { return false; },
};
export function useSafeAreaInsets() { return { top: 0, bottom: 0, left: 0, right: 0 }; }
const colors = new Proxy({}, { get: () => '#123456' });
export function useColors() { return colors; }
export function LinearGradient({ children, testID }: { children?: React.ReactNode; testID?: string }) {
  return <View testID={testID}>{children}</View>;
}
export function Feather() { return null; }
export function BluebirdLogo() { return null; }
export function useMemberFeatureAccess() { return window.__access; }
export function useMembershipEntitlement() { return { state: { kind: 'loading' }, clerkUserId: 'user_test', refresh() {} }; }
