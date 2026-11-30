import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { BluebirdLogo } from '@/components/BluebirdLogo';
import { useColors } from '@/hooks/useColors';
import { TIER_COLORS } from '@/lib/membershipPlans';
import {
  formatProductionPlanPrice,
  type ProductionMembershipPlanCatalog,
} from '@/lib/productionMembershipPlans';

export type MembershipJoinVariant = 'never' | 'expired' | 'inactive';

const COPY: Record<MembershipJoinVariant, { heading: string; bannerTitle: string; bannerBody: string; section: string }> = {
  never: {
    heading: 'Become a member',
    bannerTitle: 'Your journey starts here',
    bannerBody: 'Unlock exclusive flights and connect with fellow Bluebird members.',
    section: 'Choose your membership',
  },
  expired: {
    heading: 'Your membership',
    bannerTitle: 'Membership expired',
    bannerBody: 'Renew to join flight queues, use Skip the Line, and connect with fellow Bluebird members again.',
    section: 'Renew your membership',
  },
  inactive: {
    heading: 'Your membership',
    bannerTitle: 'Membership inactive',
    bannerBody: 'Your membership is not active. Renew to join flight queues, use Skip the Line, and connect with fellow Bluebird members again.',
    section: 'Renew your membership',
  },
};

/**
 * Membership tab for accounts without an active membership: never
 * subscribed, expired, or otherwise inactive. Plans, prices, and benefits come
 * from the public plan catalog; selection continues in the existing checkout.
 */
export function MembershipJoinView({
  variant,
  catalog,
  catalogLoading,
  catalogError,
  onRetryCatalog,
  topPad,
  bottomPad,
}: {
  variant: MembershipJoinVariant;
  catalog: ProductionMembershipPlanCatalog | null | undefined;
  catalogLoading: boolean;
  catalogError: boolean;
  onRetryCatalog: () => void;
  topPad: number;
  bottomPad: number;
}) {
  const colors = useColors();
  const copy = COPY[variant];
  const plans = (catalog?.plans ?? []).filter((plan) => plan.tier === 'base' || plan.tier === 'plus');
  return (
    <View style={[styles.root, { backgroundColor: colors.offWhite }]} testID={`membership-join-${variant}`}>
      <ScrollView
        style={{ backgroundColor: colors.offWhite }}
        contentContainerStyle={[styles.scroll, { paddingTop: topPad + 12, paddingBottom: bottomPad + 96 }]}
        showsVerticalScrollIndicator={false}
      >
        <Text style={[styles.eyebrow, { color: colors.mutedForegroundLight }]}>Membership</Text>
        <Text style={[styles.heading, { color: colors.textOnSurface }]} testID="membership-join-heading">{copy.heading}</Text>
        <LinearGradient
          colors={[colors.backgroundMid, colors.primary]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.banner}
          testID="membership-join-banner"
        >
          <View pointerEvents="none" style={styles.bannerPattern}>
            <View style={styles.bannerArc} />
            <View style={styles.bannerArcSmall} />
          </View>
          <BluebirdLogo variant="full" size="small" />
          <Text style={[styles.bannerTitle, { color: colors.textOnBrand }]} testID="membership-join-banner-title">{copy.bannerTitle}</Text>
          <Text style={[styles.bannerBody, { color: colors.mutedOnBrand }]}>{copy.bannerBody}</Text>
        </LinearGradient>

        <Text style={[styles.section, { color: colors.textOnSurface }]} testID="membership-join-section">{copy.section}</Text>
        <View style={styles.plans}>
          {catalogLoading ? (
            <ActivityIndicator color={colors.primary} testID="membership-catalog-loading" />
          ) : catalogError || !catalog ? (
            <View style={styles.planError}>
              <Text style={[styles.planErrorText, { color: colors.mutedForegroundLight }]}>
                Couldn’t load plan information. Please try again.
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                style={[styles.retryBtn, { backgroundColor: colors.primary }]}
                onPress={onRetryCatalog}
              >
                <Text style={[styles.retryText, { color: colors.primaryForeground }]}>Try again</Text>
              </TouchableOpacity>
            </View>
          ) : plans.length === 0 ? (
            <Text style={[styles.planErrorText, { color: colors.mutedForegroundLight }]} testID="membership-catalog-empty">
              No membership plans are listed right now.
            </Text>
          ) : plans.map((plan) => (
            <View
              key={plan.tier}
              testID={`clerk-membership-plan-${plan.tier}`}
              style={[styles.planCard, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <Text style={[styles.planName, { color: TIER_COLORS[plan.tier as keyof typeof TIER_COLORS] ?? colors.primary }]}>{plan.name}</Text>
              <Text style={[styles.planPrice, { color: colors.mutedForegroundLight }]}>{formatProductionPlanPrice(plan)}</Text>
              {plan.tagline ? (
                <Text style={[styles.planTagline, { color: colors.mutedForegroundLight }]}>{plan.tagline}</Text>
              ) : null}
              {(catalog.cardFeatures[plan.tier] ?? []).map((feature) => (
                <View key={feature} style={styles.featureRow}>
                  <Text style={[styles.featureCheck, { color: colors.primary }]}>✓</Text>
                  <Text style={[styles.featureText, { color: colors.textOnSurface }]}>{feature}</Text>
                </View>
              ))}
              <TouchableOpacity
                testID={`clerk-membership-select-${plan.tier}`}
                accessibilityRole="button"
                onPress={() => router.push({ pathname: '/membership/checkout', params: { mode: 'purchase', tier: plan.tier } } as never)}
                style={[styles.selectBtn, { backgroundColor: colors.primary }]}
              >
                <Text style={[styles.selectText, { color: colors.primaryForeground }]}>Select {plan.name}</Text>
              </TouchableOpacity>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 20, gap: 12 },
  eyebrow: { fontFamily: 'Inter_500Medium', fontSize: 13, letterSpacing: 0.2 },
  heading: { fontFamily: 'Inter_700Bold', fontSize: 30, lineHeight: 36, letterSpacing: -0.5 },
  banner: { borderRadius: 24, minHeight: 168, paddingHorizontal: 20, paddingVertical: 18, overflow: 'hidden', gap: 10, marginTop: 4 },
  bannerPattern: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  bannerArc: {
    position: 'absolute', width: 220, height: 220, borderRadius: 110, borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)', right: -70, top: -80,
  },
  bannerArcSmall: {
    position: 'absolute', width: 140, height: 140, borderRadius: 70, borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)', right: -20, bottom: -50,
  },
  bannerTitle: { fontFamily: 'Inter_700Bold', fontSize: 24, lineHeight: 30, letterSpacing: -0.3, marginTop: 8 },
  bannerBody: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21 },
  section: { fontFamily: 'Inter_700Bold', fontSize: 20, marginTop: 14 },
  plans: { gap: 12 },
  planCard: {
    borderRadius: 18, borderWidth: 1, padding: 16,
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowRadius: 12, shadowOpacity: 0.04, elevation: 2,
  },
  planName: { fontFamily: 'Inter_700Bold', fontSize: 18 },
  planPrice: { fontFamily: 'Inter_500Medium', fontSize: 13, marginTop: 2, marginBottom: 8 },
  planTagline: { fontFamily: 'Inter_400Regular', fontSize: 12.5, lineHeight: 18, marginBottom: 8 },
  featureRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  featureCheck: { fontFamily: 'Inter_600SemiBold', fontSize: 13 },
  featureText: { fontFamily: 'Inter_400Regular', fontSize: 13, flex: 1 },
  selectBtn: { minHeight: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 12 },
  selectText: { fontFamily: 'Inter_700Bold', fontSize: 15 },
  planError: { alignItems: 'center', paddingVertical: 14 },
  planErrorText: { fontFamily: 'Inter_400Regular', fontSize: 13, textAlign: 'center' },
  retryBtn: { borderRadius: 999, paddingHorizontal: 22, paddingVertical: 11, marginTop: 16 },
  retryText: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },
});
