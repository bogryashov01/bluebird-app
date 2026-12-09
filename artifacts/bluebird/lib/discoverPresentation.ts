import { presentAircraftLabel } from './aircraftPresentation';
import { parseUsStateQuery, type UsStateQuery } from './usStates';

export function getGreetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 21) return 'Good evening';
  return 'Good night';
}

export type DiscoverFlightFilter = 'all' | 'week' | 'short';

export interface DiscoverFilterableFlight {
  fromAirport: string | null;
  toAirport: string | null;
  fromCity: string | null;
  toCity: string | null;
  aircraftType: string | null;
  departureDate: string | null;
  duration: string | null;
}

export function validDepartureDate(value: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null;
}

export function durationInMinutes(value: string | null): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(?:(\d+(?:\.\d+)?)\s*h)?(?:\s*(\d+)\s*m)?$/i);
  if (!match || (!match[1] && !match[2])) return null;
  return Math.round(Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0));
}

/** Monday-through-Sunday calendar week containing `now`, in `now`'s local timezone. */
export function isDepartureInCalendarWeek(date: Date, now: Date): boolean {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekday = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - weekday);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  return date >= start && date < end;
}

/** A three-letter (IATA) or four-letter (ICAO) airport code shape. */
const AIRPORT_CODE_SHAPE = /^[A-Z]{3,4}$/;
/** "ELP-VNY", "ELP → VNY", "elp to vny", "ELP VNY". */
const ROUTE_QUERY = /^([A-Za-z]{3,4})\s*(?:-|–|—|→|>|\bto\b|\s)\s*([A-Za-z]{3,4})$/i;

function normalizedCode(value: string | null): string | null {
  const code = value?.trim().toUpperCase() ?? '';
  return code ? code : null;
}

/** Every airport code of the catalog being searched (not only the visible results). */
export function discoverAirportCodes(flights: readonly DiscoverFilterableFlight[]): ReadonlySet<string> {
  const codes = new Set<string>();
  for (const flight of flights) {
    for (const code of [normalizedCode(flight.fromAirport), normalizedCode(flight.toAirport)]) {
      if (code) codes.add(code);
    }
  }
  return codes;
}

/**
 * What the airport reference (GET /api/airports?codes=) says about a code that
 * no listed flight uses: 'valid' (a real airport), 'unknown' (no such code),
 * 'pending' (lookup in flight) or 'unavailable' (lookup failed or not possible).
 */
export type AirportCodeReferenceStatus = 'valid' | 'unknown' | 'pending' | 'unavailable';
export type AirportCodeReference = (code: string) => AirportCodeReferenceStatus;

/** Reference status from the existing airport lookup's result for one code. */
export function airportCodeReferenceStatus(
  code: string,
  lookup: { status: 'pending' | 'error' | 'success'; data?: readonly { code: string }[] | undefined },
): AirportCodeReferenceStatus {
  if (lookup.status === 'pending') return 'pending';
  if (lookup.status === 'error' || !lookup.data) return 'unavailable';
  const wanted = code.trim().toUpperCase();
  return lookup.data.some((airport) => airport.code.trim().toUpperCase() === wanted) ? 'valid' : 'unknown';
}

/** Without reference data, a code-shaped query no flight uses stays a text search. */
const NO_AIRPORT_REFERENCE: AirportCodeReference = () => 'unknown';

/**
 * The code to confirm against the airport reference: a 3–4 letter query that
 * no listed flight uses. Null when no lookup is needed.
 */
export function discoverAirportCodeToVerify(query: string, knownCodes: ReadonlySet<string>): string | null {
  const upper = query.trim().toUpperCase();
  if (!AIRPORT_CODE_SHAPE.test(upper) || knownCodes.has(upper)) return null;
  return discoverStateQuery(upper, knownCodes) ? null : upper;
}

/**
 * The official abbreviation of the US state an airport code is in, from the
 * airport reference's `state` field (see usStateOfAirport). Null when the airport
 * is outside the US, has no state, or its record is not loaded.
 */
export type AirportStateLookup = (code: string) => string | null;

const NO_AIRPORT_STATES: AirportStateLookup = () => null;

/**
 * The US state a query asks for, if any. A code a listed flight uses still wins,
 * so state names that look like four-letter codes ("Iowa", "Ohio", "Utah") are
 * state searches unless a flight really uses that code.
 */
export function discoverStateQuery(query: string, knownCodes: ReadonlySet<string>): UsStateQuery | null {
  const trimmed = query.trim();
  if (knownCodes.has(trimmed.toUpperCase())) return null;
  return parseUsStateQuery(trimmed);
}

/**
 * Whether a state search can show results yet. 'loading' until the airport
 * records with their states have loaded, 'error' when that lookup failed with
 * nothing cached, otherwise 'ready' (also for every non-state query, and when
 * no lookup can run, such as demo mode or an empty catalog).
 */
export type DiscoverStateLookupStatus = 'ready' | 'loading' | 'error';

export function discoverStateLookupStatus(input: {
  isStateQuery: boolean;
  lookupEnabled: boolean;
  hasData: boolean;
  isError: boolean;
}): DiscoverStateLookupStatus {
  if (!input.isStateQuery || !input.lookupEnabled || input.hasData) return 'ready';
  return input.isError ? 'error' : 'loading';
}

export type DiscoverSearch =
  | { kind: 'all' }
  | { kind: 'code'; code: string }
  | { kind: 'state'; state: string; cityName: string | null }
  | { kind: 'route'; from: string; to: string }
  | { kind: 'text'; text: string };

/**
 * A query that is a recognized airport code (case-insensitive) matches that
 * airport exactly: "ELP" finds ELP–VNY and never PNE–PHL through "PhiladELPhia".
 * Two recognized codes form a route search. Anything else stays a partial,
 * case-insensitive text search over codes, cities and the aircraft label.
 */
export function parseDiscoverSearch(
  query: string,
  knownCodes: ReadonlySet<string>,
  reference: AirportCodeReference = NO_AIRPORT_REFERENCE,
): DiscoverSearch {
  const trimmed = query.trim();
  if (!trimmed) return { kind: 'all' };
  const upper = trimmed.toUpperCase();
  if (AIRPORT_CODE_SHAPE.test(upper) && knownCodes.has(upper)) return { kind: 'code', code: upper };
  // "Florida", "florida ", "FL" or "fl": flights departing from or arriving in that
  // state. An abbreviation matches by state only, so "IN" never finds "Austin".
  // A full name also keeps exact city matches ("Washington" still finds Washington, DC).
  const state = discoverStateQuery(trimmed, knownCodes);
  if (state) {
    return {
      kind: 'state',
      state: state.code,
      cityName: state.form === 'name' ? trimmed.replace(/\s+/g, ' ').toLowerCase() : null,
    };
  }
  if (AIRPORT_CODE_SHAPE.test(upper)) {
    // A real airport that no listed flight uses has zero matches; it never falls
    // back to city substrings. Until the reference answers (or if it cannot),
    // the query stays an exact code search so no unrelated route flashes up.
    // Only a code the reference confirms does not exist becomes text search.
    if (reference(upper) !== 'unknown') return { kind: 'code', code: upper };
  }
  const route = ROUTE_QUERY.exec(trimmed);
  if (route) {
    const from = route[1].toUpperCase();
    const to = route[2].toUpperCase();
    if (knownCodes.has(from) && knownCodes.has(to)) return { kind: 'route', from, to };
  }
  return { kind: 'text', text: trimmed.toLowerCase() };
}

export function discoverFlightMatchesSearch(
  flight: DiscoverFilterableFlight,
  search: DiscoverSearch,
  airportStates: AirportStateLookup = NO_AIRPORT_STATES,
): boolean {
  switch (search.kind) {
    case 'all':
      return true;
    case 'state':
      return [flight.fromAirport, flight.toAirport].some((value) => {
        const code = normalizedCode(value);
        return code !== null && airportStates(code) === search.state;
      }) || (search.cityName !== null && [flight.fromCity, flight.toCity]
        .some((city) => (city ?? '').trim().replace(/\s+/g, ' ').toLowerCase() === search.cityName));
    case 'code':
      return normalizedCode(flight.fromAirport) === search.code || normalizedCode(flight.toAirport) === search.code;
    case 'route':
      return normalizedCode(flight.fromAirport) === search.from && normalizedCode(flight.toAirport) === search.to;
    case 'text':
      // Search matches the name members see (e.g. "Midsize"), not a hidden model name.
      return [flight.fromAirport, flight.toAirport, flight.fromCity, flight.toCity, presentAircraftLabel(flight.aircraftType)]
        .some((value) => (value ?? '').toLowerCase().includes(search.text));
  }
}

/**
 * Single-flight check. Pass the catalog's codes so a code query is recognized;
 * without them the flight's own codes are used.
 */
export function discoverFlightMatchesQuery(
  flight: DiscoverFilterableFlight,
  query: string,
  knownCodes: ReadonlySet<string> = discoverAirportCodes([flight]),
): boolean {
  return discoverFlightMatchesSearch(flight, parseDiscoverSearch(query, knownCodes));
}

export function discoverFlightMatchesFilter(
  flight: DiscoverFilterableFlight,
  filter: DiscoverFlightFilter,
  now: Date,
): boolean {
  if (filter === 'week') {
    const date = validDepartureDate(flight.departureDate);
    return !!date && isDepartureInCalendarWeek(date, now);
  }
  if (filter === 'short') {
    const minutes = durationInMinutes(flight.duration);
    return minutes !== null && minutes < 240;
  }
  return true;
}

export function discoverResultCountLabel(input: {
  count: number;
  filter: DiscoverFlightFilter;
  hasQuery: boolean;
  productionReadOnly: boolean;
  /** A state search whose airport data is still loading or failed: no count yet. */
  lookupStatus?: DiscoverStateLookupStatus;
}): string {
  const { count, filter, hasQuery, productionReadOnly } = input;
  if (hasQuery && input.lookupStatus === 'loading') return 'Searching flights…';
  if (hasQuery && input.lookupStatus === 'error') return 'Search couldn’t finish';
  if (!hasQuery && filter === 'all') {
    if (count > 0) {
      return productionReadOnly
        ? `${count} available flight${count === 1 ? '' : 's'}`
        : `${count} empty legs available`;
    }
    return productionReadOnly ? 'Browse available flights' : 'Browse available empty legs';
  }
  if (hasQuery) {
    return count === 0
      ? 'No matching flights'
      : `${count} matching flight${count === 1 ? '' : 's'}`;
  }
  if (filter === 'week') {
    return count === 0
      ? 'No flights this week'
      : `${count} flight${count === 1 ? '' : 's'} this week`;
  }
  return count === 0
    ? 'No flights under 4 hrs'
    : `${count} flight${count === 1 ? '' : 's'} under 4 hrs`;
}

export function filterDiscoverFlights<T extends DiscoverFilterableFlight>(
  flights: readonly T[],
  options: {
    query: string;
    filter: DiscoverFlightFilter;
    now: Date;
    airportReference?: AirportCodeReference;
    airportStates?: AirportStateLookup;
  },
): T[] {
  // One parse for the whole catalog, so the list and the map get the same results.
  const search = parseDiscoverSearch(options.query, discoverAirportCodes(flights), options.airportReference);
  return flights.filter((flight) =>
    discoverFlightMatchesSearch(flight, search, options.airportStates) &&
    discoverFlightMatchesFilter(flight, options.filter, options.now),
  );
}

export function reconcileFeaturedFlightId(
  eligibleFlightIds: readonly string[],
  selectedId: string | null,
  random: () => number = Math.random,
): string | null {
  if (eligibleFlightIds.length === 0) return null;
  if (selectedId && eligibleFlightIds.includes(selectedId)) return selectedId;

  const candidate = random();
  const index = Math.min(
    eligibleFlightIds.length - 1,
    Math.max(0, Math.floor(candidate * eligibleFlightIds.length)),
  );
  return eligibleFlightIds[index] ?? null;
}
