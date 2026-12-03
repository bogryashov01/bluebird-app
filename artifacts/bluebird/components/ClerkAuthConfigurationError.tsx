import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useColors } from '@/hooks/useColors';
import { CLERK_AUTH_CONFIGURATION } from '@/lib/clerkAuthConfig';
import {
  ClerkStartupDiagnosticDetails,
  clerkStartupDiagnosticsVisible,
} from '@/components/ClerkStartupStateView';

export function ClerkAuthConfigurationError() {
  const colors = useColors();

  return (
    <View style={[styles.container, { backgroundColor: colors.backgroundMid }]}>
      <StatusBar style="light" />
      <Text style={[styles.title, { color: colors.textOnBrand }]}>
        Sign-in unavailable
      </Text>
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.message, { color: colors.mutedOnBrand }]}
        testID="clerk-configuration-error"
      >
        {/* Raw configuration errors name env variables; show them only with diagnostics. */}
        {(clerkStartupDiagnosticsVisible() ? CLERK_AUTH_CONFIGURATION.configurationError : null) ??
          'Sign-in is temporarily unavailable. Please try again later.'}
      </Text>
      <ClerkStartupDiagnosticDetails
        failureReason="configuration_invalid"
        snapshotReceived={false}
        isLoaded={false}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 12,
  },
  title: {
    fontSize: 24,
    fontFamily: 'Inter_700Bold',
    textAlign: 'center',
  },
  message: {
    fontSize: 15,
    fontFamily: 'Inter_400Regular',
    lineHeight: 22,
    textAlign: 'center',
  },
});
