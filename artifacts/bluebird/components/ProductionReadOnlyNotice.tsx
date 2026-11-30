import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { router } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { parseProductionFlightId } from '@/lib/productionFlights';
import { getProductionQueueReadOnlyMessage } from '@/lib/productionQueueReadiness';
import { logJoinNav } from '@/lib/joinNavDiagnostics';

interface ProductionReadOnlyNoticeProps {
  flightId?: string | number | null;
  title?: string;
  description?: string;
  /** Replaces the default flight/Discover button. */
  action?: { label: string; testID?: string; onPress: () => void };
}

export function ProductionReadOnlyNotice({
  flightId,
  title = 'Queue temporarily unavailable',
  description = getProductionQueueReadOnlyMessage(),
  action,
}: ProductionReadOnlyNoticeProps) {
  const colors = useColors();
  const validatedFlightId = parseProductionFlightId(flightId);

  return (
    <View
      style={[styles.container, { backgroundColor: colors.background }]}
      testID="production-read-only-notice"
    >
      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.primary + '14' }]}>
          <Feather name="lock" size={22} color={colors.primary} />
        </View>
        <Text style={[styles.title, { color: colors.textOnSurface }]}>{title}</Text>
        <Text style={[styles.description, { color: colors.mutedForegroundLight }]}>{description}</Text>

        {action ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={action.label}
            testID={action.testID}
            style={[styles.button, { backgroundColor: colors.primary }]}
            onPress={action.onPress}
          >
            <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>{action.label}</Text>
          </TouchableOpacity>
        ) : (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={validatedFlightId !== null ? 'View flight details' : 'Browse flights'}
          style={[styles.button, { backgroundColor: colors.primary }]}
          onPress={() => {
            const destination = validatedFlightId !== null
              ? `/flight/${validatedFlightId}`
              : '/(tabs)/discover';
            logJoinNav('read-only-notice', {
              routerMethod: 'replace',
              destination,
              reason: 'read-only-notice-press',
            });
            if (validatedFlightId !== null) router.replace(`/flight/${validatedFlightId}`);
            else router.replace('/(tabs)/discover');
          }}
        >
          <Text style={[styles.buttonText, { color: colors.primaryForeground }]}>
            {validatedFlightId !== null ? 'View Flight Details' : 'Browse Flights'}
          </Text>
        </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', padding: 24 },
  card: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    borderWidth: 1,
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    gap: 14,
  },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontFamily: 'Inter_700Bold', fontSize: 22, textAlign: 'center' },
  description: { fontFamily: 'Inter_400Regular', fontSize: 14, lineHeight: 21, textAlign: 'center' },
  button: { minHeight: 48, borderRadius: 14, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  buttonText: { fontFamily: 'Inter_600SemiBold', fontSize: 14 },
});
