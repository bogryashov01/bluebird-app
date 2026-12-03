import React from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { BluebirdLogo } from '@/components/BluebirdLogo';
import { useConciergeAccess } from '@/hooks/useConciergeAccess';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { conciergeShowsAvailability } from '@/lib/aiConciergePresentation';

/**
 * Custom stack header for the AI Concierge screen only.
 *
 * Matches the concierge design: back chevron, circular brand avatar,
 * left-aligned title with an availability subtitle ("Instant answers, 24/7")
 * and a status dot. Uses the same safe-area handling as the shared
 * AppHeader (insets.top on native, fixed 67px on web).
 *
 * The row grows with Dynamic Type (minHeight, not height), the back button
 * is a 44pt target, and the availability subtitle appears only when the
 * Concierge can actually be used.
 */
interface ConciergeHeaderProps {
  navigation: { goBack: () => void };
  options: { title?: string };
  back?: unknown;
}

export function ConciergeHeader({ navigation, back }: ConciergeHeaderProps) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const topPad = Platform.OS === 'web' ? 67 : insets.top;
  const { readableColumn } = useResponsiveLayout();
  const { access } = useConciergeAccess();
  const available = conciergeShowsAvailability(access);

  return (
    <View
      style={{
        backgroundColor: colors.headerBackground,
        paddingTop: topPad,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.separator,
      }}
    >
      <View style={[styles.row, readableColumn]}>
        {back ? (
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            activeOpacity={0.6}
            accessibilityRole="button"
            accessibilityLabel="Back"
            testID="header-back"
            style={styles.backBtn}
          >
            <Feather name="chevron-left" size={26} color={colors.headerForeground} />
          </TouchableOpacity>
        ) : (
          <View style={styles.backBtn} />
        )}
        <View
          style={[styles.avatar, { backgroundColor: colors.backgroundMid }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <BluebirdLogo variant="symbol" size="small" style={styles.avatarLogo} />
        </View>
        <View style={styles.titleBlock}>
          <Text
            accessibilityRole="header"
            style={[styles.title, { color: colors.headerForeground }]}
          >
            AI Concierge
          </Text>
          {available ? (
          <View style={styles.statusRow} testID="concierge-header-availability">
            <View style={[styles.statusDot, { backgroundColor: colors.primary }]} />
            <Text style={[styles.subtitle, { color: colors.primary }]}>
              Instant answers, 24/7
            </Text>
          </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    paddingVertical: 8,
    gap: 8,
  },
  backBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarLogo: { width: 28, height: 30 },
  titleBlock: { flex: 1, justifyContent: 'center' },
  title: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 16.5,
  },
  statusRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5, marginTop: 1 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  subtitle: {
    fontFamily: 'Inter_500Medium',
    fontSize: 12,
  },
});
