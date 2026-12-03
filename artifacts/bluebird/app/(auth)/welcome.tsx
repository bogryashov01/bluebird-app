import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Platform, ScrollView, Linking } from 'react-native';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { CLERK_AUTH_CONFIGURATION } from '@/lib/clerkAuthConfig';
import { BluebirdLogo } from '@/components/BluebirdLogo';
import {
  EXTERNAL_RESOURCE_OPEN_ERROR,
  openVerifiedSupportResource,
  verifiedSupportResource,
  type SupportResourceId,
} from '@/lib/supportResources';

export default function WelcomeScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const { readableColumn } = useResponsiveLayout();

  const topPad = Platform.OS === 'web' ? 67 : insets.top;
  const bottomPad = Platform.OS === 'web' ? 34 : insets.bottom;
  const [legalOpenError, setLegalOpenError] = useState(false);
  const openingLegal = useRef(false);

  // Same verified bluebirdjets.com destinations and opener as Support → Legal.
  const openLegal = async (id: Extract<SupportResourceId, 'terms' | 'privacy'>) => {
    if (openingLegal.current) return;
    openingLegal.current = true;
    setLegalOpenError(false);
    const result = await openVerifiedSupportResource(verifiedSupportResource(id), (url) => Linking.openURL(url));
    openingLegal.current = false;
    if (result === 'unavailable') setLegalOpenError(true);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.backgroundMid, paddingTop: topPad }]}>
      <StatusBar style="light" />
      {/* Scrolls only when Dynamic Type or a short window needs it. */}
      <ScrollView
        contentContainerStyle={[styles.scrollContent, readableColumn, { paddingBottom: bottomPad + 16 }]}
        showsVerticalScrollIndicator={false}
      >
      <View style={styles.content}>
        <View style={[styles.logoCircle, { backgroundColor: colors.primary + '1A' }]}>
          <BluebirdLogo variant="symbol" size="medium" style={styles.logoMark} />
        </View>

        <Text style={[styles.title, { color: colors.textOnBrand }]}>Welcome to Bluebird</Text>
        <Text style={[styles.subtitle, { color: colors.mutedOnBrand }]}>
          Sign in or join with your phone number.{'\n'}One code, and you're aboard.
        </Text>

        <TouchableOpacity
          style={[styles.pill, { backgroundColor: colors.primary }]}
          onPress={() => router.push(
            CLERK_AUTH_CONFIGURATION.authExpected ? '/(clerk-auth)/sign-in' as never : '/(auth)/phone',
          )}
          testID="welcome-phone-entry"
          activeOpacity={0.85}
        >
          <View style={styles.pillInner}>
            <Feather name="smartphone" size={17} color={colors.primaryForeground} />
            <Text style={[styles.pillText, { color: colors.primaryForeground }]}>Continue with Phone</Text>
          </View>
        </TouchableOpacity>
      </View>

      <Text style={[styles.footerText, { color: colors.mutedOnBrand }]}>
        By continuing you agree to Bluebird's{' '}
        <Text
          accessibilityRole="link"
          onPress={() => { void openLegal('terms'); }}
          style={[styles.footerLink, { color: colors.primary }]}
          testID="welcome-terms-link"
        >
          Terms of Service
        </Text> and{' '}
        <Text
          accessibilityRole="link"
          onPress={() => { void openLegal('privacy'); }}
          style={[styles.footerLink, { color: colors.primary }]}
          testID="welcome-privacy-link"
        >
          Privacy Policy
        </Text>.
      </Text>
      {legalOpenError ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[styles.footerError, { color: colors.destructive }]}
          testID="welcome-legal-open-error"
        >
          {EXTERNAL_RESOURCE_OPEN_ERROR}
        </Text>
      ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 24 },
  scrollContent: { flexGrow: 1 },
  content: { flexGrow: 1, justifyContent: 'center', alignItems: 'stretch', paddingVertical: 24 },
  logoCircle: {
    width: 68, height: 68, borderRadius: 34,
    justifyContent: 'center', alignItems: 'center', alignSelf: 'center',
    marginBottom: 20,
  },
  logoMark: { width: 44, height: 48 },
  title: {
    fontSize: 26, fontFamily: 'Inter_700Bold',
    textAlign: 'center', letterSpacing: -0.4,
  },
  subtitle: {
    fontSize: 15, fontFamily: 'Inter_400Regular',
    textAlign: 'center', marginTop: 6, marginBottom: 32, lineHeight: 22,
  },
  pill: {
    minHeight: 52, borderRadius: 999, paddingHorizontal: 20,
    justifyContent: 'center', alignItems: 'center',
  },
  pillInner: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  pillText: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  footerText: {
    fontSize: 12, fontFamily: 'Inter_400Regular',
    textAlign: 'center', lineHeight: 18, paddingHorizontal: 12,
  },
  footerLink: { fontFamily: 'Inter_500Medium' },
  footerError: {
    fontSize: 12, fontFamily: 'Inter_400Regular',
    textAlign: 'center', lineHeight: 18, marginTop: 6,
  },
});
