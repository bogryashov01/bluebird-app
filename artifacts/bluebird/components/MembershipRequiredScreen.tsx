import React from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import {
  useMemberFeatureAccess,
  useMembershipEntitlement,
} from '@/context/MembershipEntitlementContext';
import { MEMBERSHIP_REQUIRED_MESSAGE, VIEW_MEMBERSHIP_PLANS } from '@/lib/membershipEntitlement';

export function openMembershipPlans(): void {
  router.push('/(tabs)/membership' as never);
}

/** Branded screen shown in place of a member-only feature. */
export function MembershipRequiredScreen({
  heading = 'Membership required',
  description = MEMBERSHIP_REQUIRED_MESSAGE,
  icon = 'lock',
  testID = 'membership-required-screen',
  showExit = true,
  belowHeader = false,
}: {
  heading?: string;
  description?: string;
  icon?: React.ComponentProps<typeof Feather>['name'];
  testID?: string;
  /** Tab screens have the tab bar; pushed routes need a way out. */
  showExit?: boolean;
  /** Rendered under a stack header that already covers the top safe area. */
  belowHeader?: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const topInset = belowHeader ? 0 : Platform.OS === 'web' ? 54 : insets.top;
  return (
    <View
      testID={testID}
      style={[styles.root, { backgroundColor: colors.offWhite, paddingTop: topInset + 24 }]}
    >
      <LinearGradient
        colors={[colors.backgroundMid, colors.primary]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.banner}
      >
        <View style={styles.iconWrap}>
          <Feather name={icon} size={22} color={colors.textOnBrand} />
        </View>
        <Text style={[styles.heading, { color: colors.textOnBrand }]}>{heading}</Text>
        <Text style={[styles.description, { color: colors.mutedOnBrand }]}>{description}</Text>
      </LinearGradient>
      <TouchableOpacity
        testID={`${testID}-view-plans`}
        accessibilityRole="button"
        accessibilityLabel={VIEW_MEMBERSHIP_PLANS}
        onPress={openMembershipPlans}
        style={[styles.button, { backgroundColor: colors.primary }]}
      >
        <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{VIEW_MEMBERSHIP_PLANS}</Text>
      </TouchableOpacity>
      {showExit ? (
        <TouchableOpacity
          accessibilityRole="button"
          testID={`${testID}-back`}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/discover' as never))}
          style={styles.back}
        >
          <Text style={[styles.link, { color: colors.primary }]}>{router.canGoBack() ? 'Back' : 'Go to Discover'}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

/**
 * Renders children only for an active membership. Children are not mounted
 * otherwise, so their member-only requests never start.
 */
export function MemberFeatureGate({
  children,
  heading,
  description,
  icon,
  testID,
  showExit,
  belowHeader,
}: {
  children: React.ReactNode;
  showExit?: boolean;
  belowHeader?: boolean;
  heading?: string;
  description?: string;
  icon?: React.ComponentProps<typeof Feather>['name'];
  testID?: string;
}) {
  const access = useMemberFeatureAccess();
  const { refresh } = useMembershipEntitlement();
  const colors = useColors();
  if (access === 'allowed') return <>{children}</>;
  if (access === 'loading') {
    return (
      <View style={[styles.centered, { backgroundColor: colors.offWhite }]} testID="member-feature-loading">
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  if (access === 'error') {
    return (
      <View style={[styles.centered, { backgroundColor: colors.offWhite }]} testID="member-feature-error">
        <Text style={[styles.errorTitle, { color: colors.textOnSurface }]}>Membership status unavailable</Text>
        <Text style={[styles.errorBody, { color: colors.mutedForegroundLight }]}>
          We couldn’t confirm your membership. Please try again.
        </Text>
        <TouchableOpacity accessibilityRole="button" onPress={refresh} testID="member-feature-retry">
          <Text style={[styles.link, { color: colors.primary }]}>Try again</Text>
        </TouchableOpacity>
      </View>
    );
  }
  return (
    <MembershipRequiredScreen
      heading={heading}
      description={description}
      icon={icon}
      testID={testID}
      showExit={showExit}
      belowHeader={belowHeader}
    />
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 20, gap: 20 },
  banner: { borderRadius: 24, padding: 24, gap: 12, overflow: 'hidden' },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  heading: { fontFamily: 'Inter_700Bold', fontSize: 24, lineHeight: 30 },
  description: { fontFamily: 'Inter_400Regular', fontSize: 15, lineHeight: 22 },
  button: { minHeight: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 20 },
  buttonText: { fontFamily: 'Inter_700Bold', fontSize: 16 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 10 },
  errorTitle: { fontFamily: 'Inter_700Bold', fontSize: 20, textAlign: 'center' },
  errorBody: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, textAlign: 'center' },
  link: { fontFamily: 'Inter_600SemiBold', fontSize: 15 },
  back: { alignSelf: 'center', paddingVertical: 8 },
});
