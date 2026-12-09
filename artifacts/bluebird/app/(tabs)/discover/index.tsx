import React, { useEffect, useState } from 'react';
import { ThemedTextInput } from '@/components/ThemedTextInput';
import {
  AppState, View, Text, StyleSheet, FlatList, TouchableOpacity, Alert,
  RefreshControl, ActivityIndicator, Platform, Image, ScrollView,
} from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useColors } from '@/hooks/useColors';
import { useResponsiveLayout } from '@/hooks/useResponsiveLayout';
import { useCountdownClock } from '@/hooks/useCountdownClock';
import {
  joinDateAndPeriod,
  presentDeparturePeriod,
  presentWaitlistCountdown,
  type WaitlistCountdown,
} from '@/lib/flightSchedulePresentation';
import {
  getGetQueueStatusQueryKey, getListFlightsQueryKey, getListTripsQueryKey,
  useListFlights, useGetQueueStatus, useListTrips,
  type QueueEntry, type Trip,
} from '@workspace/api-client-react';
import { useAuth } from '@/context/AuthContext';
import { useConciergeAccess } from '@/hooks/useConciergeAccess';
import { isLegacyMemberQueryEnabled, shouldUseLocalFlightReadMode } from '@/lib/clerkAuthSession';
import {
  airportCodeReferenceStatus,
  discoverAirportCodes,
  discoverAirportCodeToVerify,
  discoverStateLookupStatus,
  discoverStateQuery,
  type DiscoverStateLookupStatus,
  discoverResultCountLabel,
  durationInMinutes,
  filterDiscoverFlights,
  getGreetingForHour,
  reconcileFeaturedFlightId,
  validDepartureDate,
  type DiscoverFlightFilter,
} from '@/lib/discoverPresentation';
import FlightMapView from '@/components/FlightMap';
import { BluebirdLogo } from '@/components/BluebirdLogo';
import {
  fetchProductionAirports,
  fetchProductionAirportsInBatches,
  fetchProductionFlights,
  getFlightImagePresentation,
  getFlightAirportCodes,
  isLocalFlightReadMode,
  mapLocalFlight,
  parseProductionFlightId,
  productionReadRetryDelay,
  PRODUCTION_FLIGHTS_QUERY_KEY,
  shouldRetryProductionRead,
  type AirportRecord,
  type FlightView,
} from '@/lib/productionFlights';
import { fetchFullAppDemoFlights } from '@/lib/fullAppDemoLiveReads';
import { usStateOfAirport } from '@/lib/usStates';
import { presentAircraft, presentAircraftLabel } from '@/lib/aircraftPresentation';
const NO_AIRPORTS: AirportRecord[] = [];
const AIRCRAFT_IMAGES: { match: RegExp; source: any }[] = [
  { match: /gulfstream|g280|challenger|falcon/i, source: require('@/assets/images/aircraft-heavy.jpg') },
  { match: /king air|pilatus|pc-12|turboprop/i, source: require('@/assets/images/aircraft-turboprop.jpg') },
  { match: /phenom|xls|latitude/i, source: require('@/assets/images/aircraft-midsize.jpg') },
];
const LIGHT_JET = require('@/assets/images/aircraft-light.jpg');

function aircraftImage(type: string | null) {
  return AIRCRAFT_IMAGES.find((a) => a.match.test(type ?? ''))?.source ?? LIGHT_JET;
}

/**
 * Departure date (origin airport's calendar day) and approximate period, as on
 * the web: "Wed, Dec 10 · Late morning". The waitlist closing time is shown
 * separately, as a countdown, and never here.
 */
function formatDateTime(flight: FlightView): string {
  const date = validDepartureDate(flight.departureDate);
  const dateLabel = date
    ? date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    : null;
  return joinDateAndPeriod(dateLabel, presentDeparturePeriod(flight)) ?? 'Schedule unavailable';
}

function formatDepartureDate(flight: FlightView): string {
  const date = validDepartureDate(flight.departureDate);
  const dateLabel = date
    ? date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    : null;
  return joinDateAndPeriod(dateLabel, presentDeparturePeriod(flight)) ?? 'Departure date unavailable';
}

function waitlistAccessibilityText(countdown: WaitlistCountdown): string {
  return countdown.label ? ` ${countdown.label}.` : '';
}

function featuredPrice(flight: FlightView): string | null {
  if (flight.totalPrice !== null && Number.isFinite(flight.totalPrice) && flight.totalPrice >= 0) {
    return `${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(flight.totalPrice)} total`;
  }
  if (flight.pricePerHour !== null && Number.isFinite(flight.pricePerHour) && flight.pricePerHour > 0) {
    return `${new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(flight.pricePerHour)}/hr`;
  }
  return null;
}

function airportLabel(code: string | null, city: string | null): string {
  return code || city || '—';
}

type FlightFilter = DiscoverFlightFilter;

let lastFlightDetailsOpenAt = 0;

function openFlightDetails(flight: FlightView, demoMode = false): void {
  const id = typeof flight.id === 'string' ? flight.id.trim() : '';
  if (!id || (flight.source === 'production' && parseProductionFlightId(id) === null)) {
    const message = 'Flight details aren’t available for this flight.';
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.alert(message);
    } else {
      Alert.alert('Flight unavailable', message);
    }
    return;
  }
  const now = Date.now();
  if (now - lastFlightDetailsOpenAt < 600) return;
  lastFlightDetailsOpenAt = now;

  router.push(demoMode
    ? { pathname: '/demo/flight/[id]' as any, params: { id } }
    : { pathname: '/flight/[id]', params: { id } });
}

interface HeaderProps {
  colors: ReturnType<typeof useColors>;
  topPad: number;
  demoMode: boolean;
  showConcierge: boolean;
  greetingText: string;
  userName?: string;
  resultCount: number;
  productionReadOnly: boolean;
  featured?: FlightView;
  search: string;
  onSearchChange: (t: string) => void;
  onClearSearch: () => void;
  view: 'list' | 'map';
  onViewChange: (v: 'list' | 'map') => void;
  mapFlights: FlightView[];
  mapAirports: AirportRecord[];
  mapLoading: boolean;
  mapError: boolean;
  onMapRetry: () => void;
  onMapGestureActive?: (active: boolean) => void;
  filter: FlightFilter;
  filters: FlightFilter[];
  onFilterChange: (filter: FlightFilter) => void;
  showEmpty: boolean;
  stateLookup: DiscoverStateLookupStatus;
  stateLookupRetrying: boolean;
  onStateLookupRetry: () => void;
  hasActiveQuery: boolean;
  onClearSearchFromEmpty: () => void;
  nowMs: number;
}

/**
 * Module-level header component with a stable type identity so the FlatList
 * never remounts it (and its TextInput) between renders — this keeps the
 * search input focused while typing.
 */
const DiscoverHeader = React.memo(function DiscoverHeader({
  colors, topPad, demoMode, showConcierge, greetingText, userName, resultCount, productionReadOnly, featured, search, onSearchChange, onClearSearch,
  view, onViewChange, mapFlights, mapAirports, mapLoading, mapError, onMapRetry, onMapGestureActive,
  filter, filters, onFilterChange, showEmpty, stateLookup, stateLookupRetrying, onStateLookupRetry,
  hasActiveQuery, onClearSearchFromEmpty, nowMs,
}: HeaderProps) {
  const featuredCountdown = presentWaitlistCountdown(featured?.queueClosesAt, nowMs);
  const featuredImage = featured
    ? featured.imageUrl
      ? { uri: featured.imageUrl }
      : null
    : null;
  // Customer-facing name and code (see lib/aircraftPresentation); raw fields stay on `featured`.
  const featuredAircraftDisplay = presentAircraft(featured);
  const featuredAircraft = featuredAircraftDisplay.name;
  const featuredPriceLabel = featured ? featuredPrice(featured) : null;
  const featuredDetails = [
    featuredAircraft,
    featuredAircraftDisplay.code,
    featuredPriceLabel,
  ].filter((value, index, values): value is string => !!value && values.indexOf(value) === index);

  return (
    <View>
      {/* Logo + concierge */}
      <View style={[styles.topBar, { paddingTop: topPad }]}>
        <View style={styles.logoRow}>
          <BluebirdLogo variant="symbol" size="small" style={styles.logoImg} />
        </View>
        {showConcierge ? (
          <TouchableOpacity
            style={[styles.conciergeBtn, { backgroundColor: colors.card }]}
            onPress={() => router.push('/concierge')}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            accessibilityLabel="AI Concierge"
            accessibilityHint="Opens AI Concierge. Availability depends on your account."
          >
            <Feather name="message-circle" size={18} color={colors.foreground} />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Greeting */}
      <Text testID="discover-greeting" numberOfLines={2} style={[styles.greeting, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]}>
        {greetingText}{userName ? `, ${userName}` : ''}
      </Text>
      <Text testID="discover-result-count" style={[styles.subGreeting, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}>
        {discoverResultCountLabel({
          count: resultCount,
          filter,
          hasQuery: hasActiveQuery,
          productionReadOnly,
          lookupStatus: stateLookup,
        })}
      </Text>
      {/* Featured empty leg stays independent of the active search and filters. */}
      {featured && (
        <TouchableOpacity
          testID={`discover-featured-card-${featured.id}`}
          style={styles.featuredWrap}
          activeOpacity={0.85}
          onPress={() => openFlightDetails(featured, demoMode)}
          accessibilityRole="button"
          accessibilityLabel={`Featured flight from ${airportLabel(featured.fromAirport, featured.fromCity)} to ${airportLabel(featured.toAirport, featured.toCity)}. ${formatDepartureDate(featured)}.${waitlistAccessibilityText(featuredCountdown)}`}
        >
          <View style={[styles.featuredImage, { backgroundColor: colors.backgroundMid }]}>
            {featuredImage && (
              <Image
                testID="discover-featured-image"
                source={featuredImage}
                style={[StyleSheet.absoluteFill, styles.featuredImageShape]}
                resizeMode="cover"
              />
            )}
            <LinearGradient
              colors={[colors.discoverHeroOverlayTop, colors.discoverHeroOverlayBottom]}
              style={styles.featuredOverlay}
            />
            <View style={[styles.featuredBadge, { backgroundColor: colors.primary }]}>
              <Text style={[styles.featuredBadgeText, { color: colors.primaryForeground, fontFamily: 'Inter_700Bold' }]}>
                {featured.source === 'local' ? 'SAMPLE FLIGHT' : 'FEATURED EMPTY LEG'}
              </Text>
            </View>
            <View style={styles.featuredBottom}>
              <Text numberOfLines={2} style={[styles.featuredRoute, { color: colors.textOnBrand, fontFamily: 'Inter_700Bold' }]}>
                {airportLabel(featured.fromAirport, featured.fromCity)} → {airportLabel(featured.toAirport, featured.toCity)}
              </Text>
              <Text testID="discover-featured-date" style={[styles.featuredMeta, { color: colors.mutedOnBrand, fontFamily: 'Inter_400Regular' }]}>
                {formatDepartureDate(featured)}
              </Text>
              {featuredCountdown.label && (
                <Text
                  testID="discover-featured-waitlist"
                  style={[styles.featuredMeta, { color: colors.textOnBrand, fontFamily: 'Inter_600SemiBold' }]}
                  numberOfLines={1}>
                  {featuredCountdown.label}
                </Text>
              )}
              {featuredDetails.length > 0 && (
                <Text testID="discover-featured-details" style={[styles.featuredDetails, { color: colors.mutedOnBrand, fontFamily: 'Inter_400Regular' }]} numberOfLines={1}>
                  {featuredDetails.join(' · ')}
                </Text>
              )}
            </View>
          </View>
        </TouchableOpacity>
      )}

      {/* Search */}
      <View style={[styles.searchWrap, { backgroundColor: colors.card }]}>
        <Feather name="search" size={16} color={colors.mutedForeground} />
        <ThemedTextInput
          style={[styles.searchInput, { color: colors.foreground, fontFamily: 'Inter_400Regular' }]}
          placeholder="Search city, airport or state"
          placeholderTextColor={colors.mutedForeground}
          value={search}
          onChangeText={onSearchChange}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="never"
        />
        {search.length > 0 && (
          <TouchableOpacity
            onPress={onClearSearch}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityLabel="Clear search"
          >
            <Feather name="x" size={16} color={colors.mutedForeground} />
          </TouchableOpacity>
        )}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterRow}
        accessibilityLabel="Flight filters"
      >
        {filters.map((item) => {
          const label = item === 'all' ? 'All' : item === 'week' ? 'This Week' : 'Under 4 hrs';
          const selected = filter === item;
          return (
            <TouchableOpacity
              key={item}
              testID={`discover-filter-${item}`}
              style={[
                styles.filterChip,
                { borderColor: colors.border },
                selected && { backgroundColor: colors.primary, borderColor: colors.primary },
              ]}
              onPress={() => onFilterChange(item)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Filter flights: ${label}`}
            >
              <Text style={[
                styles.filterText,
                { color: selected ? colors.primaryForeground : colors.mutedForeground, fontFamily: 'Inter_500Medium' },
              ]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* List / Map toggle */}
      <View style={styles.toggleRow}>
        <TouchableOpacity
          style={[styles.toggleBtn, view === 'list' && { backgroundColor: colors.card }]}
          onPress={() => onViewChange('list')}
          accessibilityRole="tab"
          accessibilityState={{ selected: view === 'list' }}
        >
          <Text style={[
            styles.toggleText,
            { fontFamily: 'Inter_600SemiBold' },
            { color: view === 'list' ? colors.foreground : colors.mutedForeground },
          ]}>List</Text>
        </TouchableOpacity>
        {!demoMode && (
          <TouchableOpacity
            style={[styles.toggleBtn, view === 'map' && { backgroundColor: colors.card }]}
            onPress={() => onViewChange('map')}
            accessibilityRole="tab"
            accessibilityState={{ selected: view === 'map' }}
          >
            <Text style={[
              styles.toggleText,
              { fontFamily: 'Inter_600SemiBold' },
              { color: view === 'map' ? colors.foreground : colors.mutedForeground },
            ]}>Map</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* A state search waits for the airport states before showing any result,
          empty state or map, and offers a retry if they could not be loaded. */}
      {stateLookup === 'loading' && (
        <View testID="discover-state-search-loading" style={styles.mapPlaceholder}>
          <ActivityIndicator color={colors.primary} />
        </View>
      )}
      {stateLookup === 'error' && (
        <View testID="discover-state-search-error" style={styles.mapPlaceholder}>
          <Feather name="wifi-off" size={28} color={colors.mutedForeground} />
          <Text style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}>
            Couldn’t load airport states for this search. Check your connection and try again.
          </Text>
          <TouchableOpacity
            testID="discover-state-search-retry"
            style={[styles.retryBtn, { borderColor: colors.border }]}
            onPress={onStateLookupRetry}
            disabled={stateLookupRetrying}
            accessibilityRole="button"
          >
            {stateLookupRetrying
              ? <ActivityIndicator color={colors.primary} />
              : <Text style={[styles.retryText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>Try again</Text>}
          </TouchableOpacity>
        </View>
      )}

      {stateLookup === 'ready' && view === 'map' && (
        mapFlights.length > 0 ? (
          mapLoading ? (
            <View style={styles.mapPlaceholder}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : mapError ? (
            <View style={styles.mapPlaceholder}>
              <Feather name="wifi-off" size={28} color={colors.mutedForeground} />
      <Text style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}>
                Couldn’t load airport locations
              </Text>
              <TouchableOpacity
                style={[styles.retryBtn, { borderColor: colors.border }]}
                onPress={onMapRetry}
              >
                <Text style={[styles.retryText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>
                  Try again
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <FlightMapView
              flights={mapFlights}
              airports={mapAirports}
              onMapGestureActive={onMapGestureActive}
            />
          )
        ) : (
          <View style={styles.mapPlaceholder}>
            <Feather name="map" size={28} color={colors.mutedForeground} />
            <Text style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}>
              {demoMode
                ? hasActiveQuery || filter !== 'all'
                  ? 'No flights match your search or filters.'
                  : 'No live flights are currently available.'
                : 'No flights match'}
            </Text>
            {(hasActiveQuery || filter !== 'all') && (
              <TouchableOpacity style={[styles.retryBtn, { borderColor: colors.border }]} onPress={onClearSearchFromEmpty}>
                <Text style={[styles.retryText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>
                  {filter !== 'all' ? 'Reset filters' : 'Clear search'}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )
      )}

      {stateLookup === 'ready' && showEmpty && (
        <View style={styles.mapPlaceholder}>
          <Feather name="send" size={28} color={colors.mutedForeground} style={{ transform: [{ rotate: '-45deg' }] }} />
          <Text
            testID={demoMode ? 'full-app-demo-flight-empty' : undefined}
            style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}
          >
            {demoMode
              ? hasActiveQuery || filter !== 'all'
                ? 'No flights match your search or filters.'
                : 'No live flights are currently available.'
              : 'No flights match'}
          </Text>
          {(hasActiveQuery || filter !== 'all') && (
            <TouchableOpacity style={[styles.retryBtn, { borderColor: colors.border }]} onPress={onClearSearchFromEmpty}>
              <Text style={[styles.retryText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>
                {filter !== 'all' ? 'Reset filters' : 'Clear search'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
});

export default function DiscoverScreen() {
  const colors = useColors();
  const { readableColumn } = useResponsiveLayout();
  const insets = useSafeAreaInsets();
  const { user, isLoading: authLoading, authMode, demoMode } = useAuth();
  // Shown only where the Concierge is usable: demo, or an active member with the integration on.
  const { entryVisible: conciergeEntryVisible } = useConciergeAccess();
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'list' | 'map'>('list');
  const [mapGestureActive, setMapGestureActive] = useState(false);
  const [filter, setFilter] = useState<FlightFilter>('all');
  const [greetingText, setGreetingText] = useState(() => getGreetingForHour(new Date().getHours()));
  const [featuredFlightId, setFeaturedFlightId] = useState<string | null>(null);
  // Live waitlist countdowns; refreshed on a timer, on focus and on return to the foreground.
  const nowMs = useCountdownClock();

  useFocusEffect(React.useCallback(() => {
    const refreshGreeting = () => setGreetingText(getGreetingForHour(new Date().getHours()));
    refreshGreeting();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshGreeting();
    });
    return () => subscription.remove();
  }, []));

  const localReadMode = !demoMode && shouldUseLocalFlightReadMode(authMode, isLocalFlightReadMode());
  const memberQueryEnabled = !demoMode && isLegacyMemberQueryEnabled({
    authMode,
    localDemoFlow: localReadMode,
    hasLegacyUser: !!user,
  });
  const localFlightsQuery = useListFlights({}, {
    query: { enabled: !demoMode && localReadMode, queryKey: getListFlightsQueryKey({}) },
  });
  const productionFlightsQuery = useQuery({
    queryKey: demoMode ? ['full-app-demo', ...PRODUCTION_FLIGHTS_QUERY_KEY] : PRODUCTION_FLIGHTS_QUERY_KEY,
    queryFn: ({ signal }) => demoMode
      ? fetchFullAppDemoFlights({ signal })
      : fetchProductionFlights({ signal }),
    enabled: demoMode || !localReadMode,
    retry: shouldRetryProductionRead,
    retryDelay: productionReadRetryDelay,
  });
  const flights: FlightView[] = React.useMemo(
    () => localReadMode
      ? (localFlightsQuery.data ?? []).map(mapLocalFlight)
      : productionFlightsQuery.data ?? [],
    [localReadMode, localFlightsQuery.data, productionFlightsQuery.data],
  );
  const flightsLoading = localReadMode ? localFlightsQuery.isLoading : productionFlightsQuery.isLoading;
  const flightsError = localReadMode ? localFlightsQuery.isError : productionFlightsQuery.isError;
  const flightsRefetching = localReadMode ? localFlightsQuery.isRefetching : productionFlightsQuery.isRefetching;
  const refetchFlights = localReadMode ? localFlightsQuery.refetch : productionFlightsQuery.refetch;

  // Personalized data: flights the member is already queued for or booked on
  // are hidden from Discover. Signed-out users see the full list.
  const { data: queueEntries, isLoading: queueLoading } = useGetQueueStatus({
    query: { enabled: memberQueryEnabled, queryKey: getGetQueueStatusQueryKey() },
  });
  const { data: trips, isLoading: tripsLoading } = useListTrips({
    query: { enabled: memberQueryEnabled, queryKey: getListTripsQueryKey() },
  });

  // Avoid flashing soon-to-be-hidden flights: stay in the loading state while
  // the persisted session is being restored, and while a signed-in member's
  // queue/trips data is still loading.
  const isLoading =
    flightsLoading || authLoading || (localReadMode && !!user && (queueLoading || tripsLoading));

  const excludedFlightIds = React.useMemo(() => {
    const ids = new Set<string>();
    if (!user) return ids;
    for (const e of (queueEntries as QueueEntry[]) ?? []) {
      if (e.status === 'waiting' || e.status === 'confirmed') ids.add(e.flightId);
    }
    for (const t of (trips as Trip[]) ?? []) {
      if (t.status === 'upcoming') ids.add(t.flightId);
    }
    return ids;
  }, [user, queueEntries, trips]);

  const topPad = Platform.OS === 'web' ? 64 : insets.top + 5;

  // Keep the status contract source-specific. The production API's published
  // status is a discoverability signal, not proof of queue eligibility.
  // Flights the member has already joined or booked remain hidden as before.
  const all: FlightView[] = React.useMemo(
    () => (flights ?? []).filter((f) =>
      f.status === (localReadMode ? 'available' : 'published') && !excludedFlightIds.has(f.id)),
    [flights, excludedFlightIds, localReadMode],
  );
  useEffect(() => {
    setFeaturedFlightId((current) =>
      reconcileFeaturedFlightId(all.map((flight) => flight.id), current),
    );
  }, [all]);
  const featured = all.find((flight) => flight.id === featuredFlightId);
  const q = search.trim().toLowerCase();

  const hasWeekFilter = all.some((flight) => validDepartureDate(flight.departureDate));
  const hasShortFilter = all.some((flight) => durationInMinutes(flight.duration) !== null);
  const filters = React.useMemo<FlightFilter[]>(() => [
    'all',
    ...(hasWeekFilter ? ['week' as const] : []),
    ...(hasShortFilter ? ['short' as const] : []),
  ], [hasWeekFilter, hasShortFilter]);
  const selectedFilter: FlightFilter = filters.includes(filter) ? filter : 'all';

  // A 3–4 letter query that no listed flight uses is checked against the existing
  // Production airport lookup (the same endpoint the map uses), so a real airport
  // code like ELP returns no flights instead of PNE–PHL via "PhiladELPhia".
  const catalogAirportCodes = React.useMemo(() => discoverAirportCodes(all), [all]);
  const codeToVerify = discoverAirportCodeToVerify(q, catalogAirportCodes);
  const airportCodeLookup = useQuery({
    queryKey: ['production-airports', [codeToVerify]],
    queryFn: ({ signal }) => fetchProductionAirports([codeToVerify!], { signal }),
    enabled: !demoMode && codeToVerify !== null,
    staleTime: 24 * 60 * 60 * 1000,
    retry: shouldRetryProductionRead,
    retryDelay: productionReadRetryDelay,
  });
  const codeLookupStatus = airportCodeLookup.status;
  const codeLookupData = airportCodeLookup.data;
  const airportReference = React.useMemo(
    () => demoMode || codeToVerify === null
      ? undefined
      : () => airportCodeReferenceStatus(codeToVerify, { status: codeLookupStatus, data: codeLookupData }),
    [demoMode, codeToVerify, codeLookupStatus, codeLookupData],
  );

  // A US state query ("Florida", "FL") matches by the `state` each airport record
  // carries in the existing Production airport lookup, for every airport in the
  // catalog, so list and map share one result set. Loaded once a search starts.
  const stateQuery = discoverStateQuery(q, catalogAirportCodes);
  const catalogAirportCodeList = React.useMemo(
    () => [...catalogAirportCodes].sort(),
    [catalogAirportCodes],
  );
  const catalogAirportLookup = useQuery({
    queryKey: ['production-airports', catalogAirportCodeList],
    queryFn: ({ signal }) => fetchProductionAirportsInBatches(catalogAirportCodeList, { signal }),
    enabled: !demoMode && q.length > 0 && catalogAirportCodeList.length > 0,
    staleTime: 24 * 60 * 60 * 1000,
    retry: shouldRetryProductionRead,
    retryDelay: productionReadRetryDelay,
  });
  const catalogAirports = catalogAirportLookup.data;
  const stateLookup = discoverStateLookupStatus({
    isStateQuery: stateQuery !== null,
    lookupEnabled: !demoMode && catalogAirportCodeList.length > 0,
    hasData: catalogAirports !== undefined,
    isError: catalogAirportLookup.isError,
  });
  const airportStates = React.useMemo(() => {
    if (!stateQuery || !catalogAirports) return undefined;
    const states = new Map<string, string>();
    for (const airport of catalogAirports) {
      const state = usStateOfAirport(airport);
      if (state) states.set(airport.code.trim().toUpperCase(), state);
    }
    return (code: string) => states.get(code) ?? null;
  }, [stateQuery, catalogAirports]);

  const visibleFlights = React.useMemo(
    () => filterDiscoverFlights(all, {
      query: q,
      filter: selectedFilter,
      now: new Date(),
      airportReference,
      airportStates,
    }),
    [all, q, selectedFilter, airportReference, airportStates],
  );
  const filteredFlights = visibleFlights;
  const mapFlights = visibleFlights;

  const airportCodes = React.useMemo(() => getFlightAirportCodes(mapFlights), [mapFlights]);
  const airportQuery = useQuery({
    queryKey: ['production-airports', airportCodes],
    queryFn: ({ signal }) => fetchProductionAirports(airportCodes, { signal }),
    enabled: !demoMode && view === 'map' && airportCodes.length > 0,
    retry: shouldRetryProductionRead,
    retryDelay: productionReadRetryDelay,
  });

  // Stable header props, so DiscoverHeader (and the map inside it) skip the
  // re-render when the page-scroll lock flips on every map touch.
  const onViewChange = React.useCallback((next: 'list' | 'map') => {
    setMapGestureActive(false);
    setView(next);
  }, []);
  const refetchMapAirports = airportQuery.refetch;
  const onMapRetry = React.useCallback(() => { void refetchMapAirports(); }, [refetchMapAirports]);
  const refetchCatalogAirports = catalogAirportLookup.refetch;
  const onStateLookupRetry = React.useCallback(
    () => { void refetchCatalogAirports(); },
    [refetchCatalogAirports],
  );
  // Only the first load (no airport data yet) replaces the map with a spinner or
  // error. A background refresh keeps the map mounted, with the user's position.
  const mapAirportsLoading = airportQuery.data === undefined && airportQuery.isFetching;
  const mapAirportsError = airportQuery.data === undefined && airportQuery.isError;

  const onClearSearch = React.useCallback(() => setSearch(''), []);
  const onResetResults = React.useCallback(() => {
    setSearch('');
    setFilter('all');
  }, []);
  const onRefresh = React.useCallback(async () => {
    const refreshes: Promise<unknown>[] = [refetchFlights()];
    if (view === 'map' && airportCodes.length > 0) refreshes.push(airportQuery.refetch());
    await Promise.all(refreshes);
  }, [refetchFlights, view, airportCodes, airportQuery.refetch]);

  const renderCard = ({ item }: { item: FlightView }) => {
    const countdown = presentWaitlistCountdown(item.queueClosesAt, nowMs);
    return (
    <TouchableOpacity
      testID={item.source === 'production'
        ? `production-flight-card-${item.id}`
        : demoMode ? `full-app-demo-fixture-card-${item.id}` : undefined}
      style={[styles.card, { backgroundColor: colors.card }]}
      activeOpacity={0.8}
      onPress={() => openFlightDetails(item, demoMode)}
      accessibilityRole="button"
      accessibilityLabel={`Flight from ${airportLabel(item.fromAirport, item.fromCity)} to ${airportLabel(item.toAirport, item.toCity)}. ${formatDateTime(item)}.${waitlistAccessibilityText(countdown)}`}
    >
      {getFlightImagePresentation(item) === 'unavailable' ? (
        <View style={[styles.cardThumb, styles.cardThumbPlaceholder, { backgroundColor: colors.muted }]}>
          <Feather name="image" size={20} color={colors.mutedForeground} />
        </View>
      ) : (
        <Image
          source={
            getFlightImagePresentation(item) === 'provided'
              ? { uri: item.imageUrl! }
              : aircraftImage(item.aircraftType)
          }
          style={styles.cardThumb}
        />
      )}
      <View style={styles.cardBody}>
        <Text style={[styles.cardRoute, { color: colors.foreground, fontFamily: 'Inter_700Bold' }]} numberOfLines={1}>
          {airportLabel(item.fromAirport, item.fromCity)} <Text style={{ color: colors.paleBlue }}>→</Text> {airportLabel(item.toAirport, item.toCity)}
        </Text>
        <Text style={[styles.cardMeta, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]} numberOfLines={1}>
          {[presentAircraftLabel(item.aircraftType), formatDateTime(item)].filter(Boolean).join(' · ')}
        </Text>
        {countdown.label && (
          <Text
            testID={`discover-waitlist-${countdown.state}-${item.id}`}
            style={[styles.cardMeta, {
              color: countdown.state === 'open' ? colors.primary : colors.mutedForeground,
              fontFamily: 'Inter_600SemiBold',
            }]}
            numberOfLines={1}>
            {countdown.label}
          </Text>
        )}
        {item.source === 'local' && (
          <Text
            testID={`full-app-demo-fixture-badge-${item.id}`}
            style={[styles.cardMeta, { color: colors.primary, fontFamily: 'Inter_600SemiBold', marginTop: 4 }]}
          >
            SAMPLE DATA · LOCAL QUEUE ONLY
          </Text>
        )}
      </View>
      <Feather name="chevron-right" size={17} color={colors.mutedForeground} />
    </TouchableOpacity>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {isLoading ? (
        <View testID={demoMode ? 'full-app-demo-discover-loading' : undefined} style={styles.centered}>
          <View style={[styles.skeletonHero, { backgroundColor: colors.card }]} />
          <View style={[styles.skeletonLine, { backgroundColor: colors.card }]} />
          <View style={[styles.skeletonLineShort, { backgroundColor: colors.card }]} />
          <ActivityIndicator color={colors.primary} size="small" />
        </View>
      ) : flightsError ? (
        <View style={styles.centered}>
          <Feather name="wifi-off" size={32} color={colors.mutedForeground} />
          <Text style={[styles.emptyText, { color: colors.mutedForeground, fontFamily: 'Inter_400Regular' }]}>
            Couldn’t load flights. Check your connection and try again.
          </Text>
          <TouchableOpacity
            testID={demoMode ? 'discover-flight-retry' : undefined}
            style={[styles.retryBtn, { borderColor: colors.border }]}
            onPress={() => void refetchFlights()}
            disabled={flightsRefetching}
          >
            {flightsRefetching
              ? <ActivityIndicator color={colors.primary} />
              : <Text style={[styles.retryText, { color: colors.foreground, fontFamily: 'Inter_500Medium' }]}>Try again</Text>}
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={view === 'list' && stateLookup === 'ready' ? filteredFlights : []}
          keyExtractor={(item) => item.id}
          renderItem={renderCard}
          extraData={nowMs}
          style={{ backgroundColor: colors.background }}
          contentContainerStyle={[readableColumn, { paddingBottom: 120 }]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="none"
          scrollEnabled={!(view === 'map' && mapGestureActive)}
          refreshControl={
            <RefreshControl
              refreshing={flightsRefetching || airportQuery.isRefetching}
              onRefresh={onRefresh}
              tintColor={colors.primary}
              progressBackgroundColor={colors.surface}
            />
          }
          ListHeaderComponent={
            <DiscoverHeader
              colors={colors}
              topPad={topPad}
              demoMode={demoMode}
              showConcierge={conciergeEntryVisible}
              greetingText={greetingText}
              userName={user?.name?.trim().split(/\s+/)[0] || undefined}
              resultCount={visibleFlights.length}
              productionReadOnly={!localReadMode}
              featured={featured}
              search={search}
              onSearchChange={setSearch}
              onClearSearch={onClearSearch}
              view={view}
              onViewChange={onViewChange}
              mapFlights={mapFlights}
              mapAirports={airportQuery.data ?? NO_AIRPORTS}
              mapLoading={mapAirportsLoading}
              mapError={mapAirportsError}
              onMapRetry={onMapRetry}
              onMapGestureActive={setMapGestureActive}
              filter={selectedFilter}
              filters={filters}
              onFilterChange={setFilter}
              showEmpty={view === 'list' && filteredFlights.length === 0}
              stateLookup={stateLookup}
              stateLookupRetrying={catalogAirportLookup.isFetching}
              onStateLookupRetry={onStateLookupRetry}
              hasActiveQuery={q.length > 0}
              onClearSearchFromEmpty={onResetResults}
              nowMs={nowMs}
            />
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingHorizontal: 20, paddingBottom: 8,
  },
  logoRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  logoImg: { width: 52, height: 41 },
  conciergeBtn: {
    width: 38, height: 38, borderRadius: 19,
    alignItems: 'center', justifyContent: 'center',
  },
  greeting: { fontSize: 26, letterSpacing: -0.6, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 4 },
  subGreeting: { fontSize: 15, paddingHorizontal: 20, paddingBottom: 18 },
  // Featured card
  featuredWrap: { marginHorizontal: 20, marginBottom: 20, borderRadius: 24, overflow: 'hidden' },
  featuredImage: { height: 150, width: '100%', justifyContent: 'flex-end' },
  featuredImageShape: { borderRadius: 24 },
  featuredOverlay: { ...StyleSheet.absoluteFill, borderRadius: 24 },
  featuredBadge: {
    position: 'absolute', top: 14, left: 14,
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999,
  },
  featuredBadgeText: { fontSize: 11, letterSpacing: 0.4 },
  featuredBottom: { padding: 16, gap: 3 },
  featuredRoute: { fontSize: 19, letterSpacing: -0.4 },
  featuredMeta: { fontSize: 13 },
  featuredDetails: { fontSize: 12, marginTop: 1 },

  // Search
  searchWrap: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderRadius: 999,
    paddingHorizontal: 16, paddingVertical: Platform.OS === 'web' ? 13 : 10,
    marginHorizontal: 20, marginBottom: 16,
  },
  searchInput: { flex: 1, fontSize: 15, padding: 0 },

  filterRow: { paddingHorizontal: 20, gap: 8, paddingBottom: 18 },
  filterChip: {
    minHeight: 34, justifyContent: 'center', alignItems: 'center',
    borderWidth: 1, borderRadius: 999, paddingHorizontal: 14,
  },
  filterText: { fontSize: 12 },

  // List/Map toggle
  toggleRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 20, paddingBottom: 16 },
  toggleBtn: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 10 },
  toggleText: { fontSize: 13 },

  // Flight row card
  card: {
    flexDirection: 'row', gap: 12, alignItems: 'center',
    borderRadius: 18, padding: 12,
    marginHorizontal: 20, marginBottom: 12,
  },
  cardThumb: { width: 74, height: 60, borderRadius: 12 },
  cardThumbPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  cardBody: { flex: 1, minWidth: 0 },
  cardRoute: { fontSize: 15 },
  cardMeta: { fontSize: 12.5, marginTop: 2 },

  // States
  centered: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 12 },
  skeletonHero: { width: '86%', height: 152, borderRadius: 18, opacity: 0.75 },
  skeletonLine: { width: '72%', height: 14, borderRadius: 8, opacity: 0.75 },
  skeletonLineShort: { width: '48%', height: 12, borderRadius: 8, opacity: 0.75 },
  mapPlaceholder: { alignItems: 'center', gap: 10, paddingVertical: 40 },
  emptyText: { fontSize: 15 },
  retryBtn: {
    borderWidth: 1, borderRadius: 999,
    paddingHorizontal: 20, paddingVertical: 10,
  },
  retryText: { fontSize: 14 },
});
