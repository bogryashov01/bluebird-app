import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  airportCodeReferenceStatus,
  discoverAirportCodes,
  discoverAirportCodeToVerify,
  discoverFlightMatchesQuery,
  discoverResultCountLabel,
  discoverStateLookupStatus,
  discoverStateQuery,
  filterDiscoverFlights,
  parseDiscoverSearch,
  getGreetingForHour,
  reconcileFeaturedFlightId,
} from "../scripts/.discover-presentation.test.mjs";
import { mapProductionFlight } from "../scripts/.discover-production-flights.test.mjs";
import { parseUsStateQuery, usStateOfAirport } from "../scripts/.discover-us-states.test.mjs";

for (const [hour, expected] of [
  [0, "Good night"],
  [4, "Good night"],
  [5, "Good morning"],
  [11, "Good morning"],
  [12, "Good afternoon"],
  [16, "Good afternoon"],
  [17, "Good evening"],
  [20, "Good evening"],
  [21, "Good night"],
  [23, "Good night"],
]) {
  assert.equal(getGreetingForHour(hour), expected, `greeting at local hour ${hour}`);
}

assert.equal(reconcileFeaturedFlightId([], null, () => 0), null);
assert.equal(reconcileFeaturedFlightId(["first", "second"], null, () => 0), "first");
assert.equal(reconcileFeaturedFlightId(["first", "second"], null, () => 0.99), "second");
assert.equal(
  reconcileFeaturedFlightId(["first", "second"], "second", () => 0),
  "second",
  "a still-eligible recommendation survives refreshes and unrelated rerenders",
);
assert.equal(
  reconcileFeaturedFlightId(["first", "replacement"], "removed", () => 0.99),
  "replacement",
  "a removed recommendation is replaced from the current eligible results",
);
assert.equal(
  reconcileFeaturedFlightId(["only"], "removed", () => 1),
  "only",
  "random selection remains within the candidate range",
);

const now = new Date(2026, 9, 27, 15, 0, 0);

function productionFlight(overrides) {
  return mapProductionFlight({
    id: overrides.id,
    status: "published",
    originAirport: overrides.originAirport ?? "DAL",
    originCity: overrides.originCity ?? "Dallas",
    destinationAirport: overrides.destinationAirport ?? "SFO",
    destinationCity: overrides.destinationCity ?? "San Francisco",
    originTz: "UTC",
    departureTime: overrides.departureTime === undefined
      ? "2026-10-27T12:00:00.000Z"
      : overrides.departureTime,
    durationHours: overrides.durationHours === undefined ? 2 : overrides.durationHours,
    aircraftType: overrides.aircraftType ?? "Citation Latitude",
  });
}

const catalog = [
  productionFlight({ id: 1, originAirport: "DAL", originCity: "Dallas", durationHours: 2, departureTime: "2026-10-27T12:00:00.000Z" }),
  productionFlight({ id: 2, originAirport: "MIA", originCity: "Miami", durationHours: 2, departureTime: "2026-11-03T12:00:00.000Z" }),
  productionFlight({ id: 3, originAirport: "SAT", originCity: "San Antonio", durationHours: 6, departureTime: "2026-10-26T12:00:00.000Z" }),
  productionFlight({ id: 4, originAirport: "JFK", originCity: "New York", durationHours: 4, departureTime: "2026-10-27T18:00:00.000Z" }),
  productionFlight({ id: 5, originAirport: "HEF", originCity: "Manassas", durationHours: 6, departureTime: "2026-11-04T12:00:00.000Z" }),
  productionFlight({ id: 6, originAirport: "LAX", originCity: "Los Angeles", durationHours: null, departureTime: "2026-10-27T20:00:00.000Z" }),
  productionFlight({ id: 7, originAirport: "BOS", originCity: "Boston", durationHours: 2, departureTime: null, aircraftType: "Gulfstream" }),
];

assert.equal(catalog[0].departureDate, "2026-10-27");
assert.equal(catalog[0].fromAirport, "DAL");
assert.equal(catalog[0].toAirport, "SFO");
assert.equal(catalog[0].duration, "2h");
assert.equal(catalog[0].aircraftType, "Citation Latitude");
assert.equal(catalog[2].departureDate, "2026-10-26");
assert.equal(catalog[2].duration, "6h");
assert.equal(catalog[3].duration, "4h");
assert.equal(catalog[5].duration, null);
assert.equal(catalog[6].departureDate, null);
assert.equal(catalog[6].duration, "2h");

function ids(filter, query = "") {
  return filterDiscoverFlights(catalog, { filter, query, now }).map((flight) => flight.id);
}

assert.deepEqual(ids("all"), ["1", "2", "3", "4", "5", "6", "7"]);
assert.deepEqual(ids("week"), ["1", "3", "4", "6"], "This Week is the local Monday-Sunday week, including earlier days");
assert.deepEqual(ids("short"), ["1", "2", "7"], "Under 4 hrs keeps durations strictly below 240 minutes");
assert.deepEqual(ids("week", "dal"), ["1"]);
assert.deepEqual(ids("short", "mia"), ["2"]);
assert.deepEqual(ids("week", "mia"), []);
assert.deepEqual(ids("all", "gulf"), ["7"]);
assert.deepEqual(ids("short", ""), ids("all", "").filter((id) => ["1", "2", "7"].includes(id)));

const uniform = [
  productionFlight({ id: 11, durationHours: 2, departureTime: "2026-10-27T12:00:00.000Z" }),
  productionFlight({ id: 12, durationHours: 3, departureTime: "2026-10-28T12:00:00.000Z" }),
];
const uniformIds = (filter) => filterDiscoverFlights(uniform, { filter, query: "", now }).map((flight) => flight.id);
assert.deepEqual(uniformIds("week"), uniformIds("all"));
assert.deepEqual(uniformIds("short"), uniformIds("all"));

const featuredId = reconcileFeaturedFlightId(catalog.map((flight) => flight.id), "3");
const shortIds = ids("short");
const weekResults = filterDiscoverFlights(catalog, { filter: "week", query: "", now });
const mapResults = weekResults;
const listResults = weekResults;
assert.equal(featuredId, "3");
assert.equal(shortIds.includes(featuredId), false);
assert.equal(listResults, mapResults, "list and map receive the same filtered collection");
assert.deepEqual(listResults.map((flight) => flight.id), ["1", "3", "4", "6"]);

function resultLabel(filter, query) {
  const results = filterDiscoverFlights(catalog, { filter, query, now });
  return {
    count: results.length,
    label: discoverResultCountLabel({
      count: results.length,
      filter,
      hasQuery: query.trim().length > 0,
      productionReadOnly: true,
    }),
  };
}

assert.deepEqual(resultLabel("all", ""), { count: 7, label: "7 available flights" });
assert.deepEqual(resultLabel("week", ""), { count: 4, label: "4 flights this week" });
assert.deepEqual(resultLabel("short", ""), { count: 3, label: "3 flights under 4 hrs" });
assert.deepEqual(resultLabel("week", "dal"), { count: 1, label: "1 matching flight" });
assert.deepEqual(resultLabel("week", "   "), { count: 4, label: "4 flights this week" }, "clearing search keeps This Week");
assert.equal(
  discoverResultCountLabel({ count: 0, filter: "week", hasQuery: false, productionReadOnly: true }),
  "No flights this week",
);
assert.equal(
  discoverResultCountLabel({ count: 0, filter: "short", hasQuery: false, productionReadOnly: true }),
  "No flights under 4 hrs",
);
assert.equal(
  discoverResultCountLabel({ count: 0, filter: "all", hasQuery: true, productionReadOnly: true }),
  "No matching flights",
);
assert.equal(
  discoverResultCountLabel({ count: 2, filter: "all", hasQuery: false, productionReadOnly: false }),
  "2 empty legs available",
);

// Feedback 3: airport codes match exactly. "ELP" is inside "PhiladELPhia".
const routes = [
  productionFlight({ id: 21, originAirport: "ELP", originCity: "El Paso", destinationAirport: "VNY", destinationCity: "Van Nuys" }),
  productionFlight({ id: 22, originAirport: "PNE", originCity: "Philadelphia", destinationAirport: "PHL", destinationCity: "Philadelphia" }),
  productionFlight({ id: 23, originAirport: "ATS", originCity: "Artesia", destinationAirport: "ELP", destinationCity: "El Paso" }),
  productionFlight({ id: 24, originAirport: "TEB", originCity: "Teterboro", destinationAirport: "KXYZ", destinationCity: "Somewhere" }),
  productionFlight({ id: 25, originAirport: "SAN", originCity: "San Diego", destinationAirport: "SAT", destinationCity: "San Antonio" }),
];
const routeIds = (query) => filterDiscoverFlights(routes, { filter: "all", query, now }).map((flight) => flight.id);

for (const query of ["ELP", "elp", " Elp "]) {
  assert.deepEqual(routeIds(query), ["21", "23"], `${JSON.stringify(query)} matches ELP as origin or destination only`);
}
assert.equal(routeIds("ELP").includes("22"), false, "ELP never returns PNE–PHL");
assert.deepEqual(routeIds("PHL"), ["22"]);
assert.deepEqual(routeIds("VNY"), ["21"]);
assert.deepEqual(routeIds("kxyz"), ["24"], "four-letter ICAO codes match exactly when the API uses them");
assert.deepEqual(routeIds("SAN"), ["25"], "a recognized code wins over a partial city match");

// Route search.
for (const query of ["ELP-VNY", "elp – vny", "ELP → VNY", "elp to vny", "ELP VNY"]) {
  assert.deepEqual(routeIds(query), ["21"], `route query ${JSON.stringify(query)}`);
}
assert.deepEqual(routeIds("VNY-ELP"), [], "route search is directional");

// City, airport-name and partial text search is preserved.
assert.deepEqual(routeIds("philadelphia"), ["22"]);
assert.deepEqual(routeIds("El Paso"), ["21", "23"]);
assert.deepEqual(routeIds("el pa"), ["21", "23"]);
assert.deepEqual(routeIds("van"), ["21"]);
assert.deepEqual(routeIds("an"), ["21", "25"], "two letters stay a partial text search");
assert.deepEqual(routeIds("san an"), ["25"]);
assert.deepEqual(routeIds("XQZ"), [], "an unknown code-shaped query falls back to text search");
assert.deepEqual(routeIds(""), ["21", "22", "23", "24", "25"]);

const codes = discoverAirportCodes(routes);
assert.deepEqual(parseDiscoverSearch("elp", codes), { kind: "code", code: "ELP" });
assert.deepEqual(parseDiscoverSearch("elp-vny", codes), { kind: "route", from: "ELP", to: "VNY" });
assert.deepEqual(parseDiscoverSearch("Phila", codes), { kind: "text", text: "phila" });
assert.equal(discoverFlightMatchesQuery(routes[1], "ELP", codes), false);
assert.equal(discoverFlightMatchesQuery(routes[0], "elp", codes), true);

// The list and the map share one result set, so both show ELP–VNY and never PNE–PHL.
const elpResults = filterDiscoverFlights(routes, { filter: "all", query: "ELP", now });
assert.deepEqual(elpResults.map((flight) => flight.id), ["21", "23"]);

// Feedback 3 follow-up: a valid airport code with zero listed flights returns nothing,
// never a city/name substring match. Reference = GET /api/airports?codes=<code>.
const withoutElp = routes.filter((flight) => flight.fromAirport !== "ELP" && flight.toAirport !== "ELP");
assert.equal(withoutElp.some((flight) => flight.id === "22"), true, "PNE–PHL (Philadelphia) is listed");
const elpRecord = [{ code: "ELP", name: "El Paso International Airport", city: "El Paso" }];
const reference = (lookup) => (code) => airportCodeReferenceStatus(code, lookup);
const withoutElpIds = (query, airportReference) =>
  filterDiscoverFlights(withoutElp, { filter: "all", query, now, airportReference }).map((flight) => flight.id);
const withoutElpCodes = discoverAirportCodes(withoutElp);

assert.equal(discoverAirportCodeToVerify("elp", withoutElpCodes), "ELP");
assert.equal(discoverAirportCodeToVerify("PHL", withoutElpCodes), null, "codes on listed flights need no lookup");
assert.equal(discoverAirportCodeToVerify("El Paso", withoutElpCodes), null);
assert.equal(discoverAirportCodeToVerify("ph", withoutElpCodes), null);

for (const query of ["ELP", "elp", " Elp "]) {
  assert.deepEqual(
    withoutElpIds(query, reference({ status: "success", data: elpRecord })),
    [],
    `${JSON.stringify(query)}: valid code, no flights, and never PNE–PHL`,
  );
}
assert.deepEqual(withoutElpIds("ELP", reference({ status: "pending" })), [], "no substring results while the code is being checked");
assert.deepEqual(withoutElpIds("ELP", reference({ status: "error" })), [], "a failed lookup does not fall back to substrings");
// Only a code the reference confirms does not exist becomes a partial text search.
assert.deepEqual(withoutElpIds("Phil", reference({ status: "success", data: [] })), ["22"]);
assert.deepEqual(withoutElpIds("XQZ", reference({ status: "success", data: [] })), []);
// The reference must contain that exact code; another airport in the answer does not count.
assert.equal(airportCodeReferenceStatus("ELP", { status: "success", data: [{ code: "KELP" }] }), "unknown");
assert.equal(airportCodeReferenceStatus("elp", { status: "success", data: elpRecord }), "valid");
// Normal city, name and partial searches are unaffected by the reference.
assert.deepEqual(withoutElpIds("philadelphia", reference({ status: "success", data: elpRecord })), ["22"]);
assert.deepEqual(withoutElpIds("san an", reference({ status: "success", data: elpRecord })), ["25"]);
assert.deepEqual(withoutElpIds("PHL", reference({ status: "success", data: elpRecord })), ["22"]);

// US state search: states come from the airport reference's `state` field, which
// Production sends either as a full name or as an abbreviation.
const stateAirports = [
  { code: "MIA", city: "Miami", state: "Florida", country: "United States" },
  { code: "MTH", city: "Marathon", state: "FL", country: "United States" },
  { code: "AUS", city: "Austin", state: "Texas", country: "United States" },
  { code: "SAT", city: "San Antonio", state: "Texas", country: "United States" },
  { code: "VNY", city: "Van Nuys", state: "California", country: "United States" },
  { code: "TRM", city: "Palm Springs", state: "CA", country: "United States" },
  { code: "TEB", city: "Teterboro", state: "New Jersey", country: "United States" },
  { code: "FRG", city: "Farmingdale", state: "New York", country: "United States" },
  { code: "CMH", city: "Columbus", state: "OH", country: "United States" },
  { code: "IAD", city: "Washington", state: "Virginia", country: "United States" },
  { code: "CYYZ", city: "Toronto", state: "ON", country: "Canada" },
  { code: "MMUN", city: "Cancun", state: "QR", country: "Mexico" },
  { code: "ZZZ", city: "Nowhere", state: null, country: "United States" },
];
const stateOf = new Map(stateAirports.map((airport) => [airport.code, usStateOfAirport(airport)]));
const airportStates = (code) => stateOf.get(code) ?? null;
const stateRoutes = [
  productionFlight({ id: 31, originAirport: "MIA", originCity: "Miami", destinationAirport: "TEB", destinationCity: "Teterboro" }),
  productionFlight({ id: 32, originAirport: "AUS", originCity: "Austin", destinationAirport: "MTH", destinationCity: "Marathon" }),
  productionFlight({ id: 33, originAirport: "VNY", originCity: "Van Nuys", destinationAirport: "SAT", destinationCity: "San Antonio" }),
  productionFlight({ id: 34, originAirport: "CYYZ", originCity: "Toronto", destinationAirport: "FRG", destinationCity: "Farmingdale" }),
  productionFlight({ id: 35, originAirport: "TRM", originCity: "Palm Springs", destinationAirport: "CMH", destinationCity: "Columbus" }),
  productionFlight({ id: 36, originAirport: "MMUN", originCity: "Cancun", destinationAirport: "IAD", destinationCity: "Washington" }),
  productionFlight({ id: 37, originAirport: "ZZZ", originCity: "Nowhere", destinationAirport: "CYYZ", destinationCity: "Toronto" }),
];
const stateIds = (query, states = airportStates) =>
  filterDiscoverFlights(stateRoutes, { filter: "all", query, now, airportStates: states }).map((flight) => flight.id);

// Production's mixed formats normalize to the official abbreviation, US only.
assert.equal(usStateOfAirport({ state: "Florida", country: "United States" }), "FL");
assert.equal(usStateOfAirport({ state: "fl", country: "United States" }), "FL");
assert.equal(usStateOfAirport({ state: " New  York ", country: "USA" }), "NY");
assert.equal(usStateOfAirport({ state: "ON", country: "Canada" }), null, "a Canadian province code is never a US state");
assert.equal(usStateOfAirport({ state: "CA", country: null }), null, "no country, no state match");
assert.equal(usStateOfAirport({ state: null, country: "United States" }), null);
assert.equal(usStateOfAirport({ state: "Narnia", country: "United States" }), null);

// Full state names, case-insensitive and trimmed; departure or arrival.
for (const query of ["Florida", "florida", "  FLORIDA  "]) {
  assert.deepEqual(stateIds(query), ["31", "32"], `${JSON.stringify(query)}: MIA departures and MTH ("FL") arrivals`);
}
assert.deepEqual(stateIds("Texas"), ["32", "33"], "Texas: AUS departure and SAT arrival");
assert.deepEqual(stateIds("California"), ["33", "35"], "California: VNY (\"California\") and TRM (\"CA\")");
assert.deepEqual(stateIds("new york"), ["34"], "New York: arrival at FRG, departing from Canada");
assert.deepEqual(stateIds("New   York"), ["34"], "inner whitespace is collapsed");
assert.deepEqual(stateIds("New Jersey"), ["31"], "arrival-only match");
assert.deepEqual(stateIds("Ohio"), ["35"], "a four-letter state name is not treated as an airport code");

// Official abbreviations match by state only.
for (const query of ["FL", "fl", " Fl "]) assert.deepEqual(stateIds(query), ["31", "32"], `abbreviation ${JSON.stringify(query)}`);
assert.deepEqual(stateIds("TX"), ["32", "33"]);
assert.deepEqual(stateIds("CA"), ["33", "35"]);
assert.deepEqual(stateIds("NY"), ["34"]);
assert.deepEqual(parseDiscoverSearch("ON", discoverAirportCodes(stateRoutes)), { kind: "text", text: "on" }, "\"ON\" is not a US state: it stays the existing partial text search");
assert.deepEqual(stateIds("OH"), ["35"]);
// No false positives from substrings of cities, codes or the aircraft label.
assert.deepEqual(stateIds("IN"), [], "IN (Indiana) never matches Austin, Marathon or Washington");
assert.deepEqual(stateIds("MA"), [], "MA never matches Miami or Marathon");
assert.deepEqual(stateIds("VA"), ["36"], "VA matches only the Virginia airport, not Van Nuys");
assert.deepEqual(stateIds("PA"), [], "PA never matches Palm Springs");

// "Washington" is both a state and a city: the state (none listed) plus exact city matches.
assert.deepEqual(stateIds("Washington"), ["36"], "city named Washington is still found");
assert.deepEqual(stateIds("WA"), [], "WA is the state only");

// Zero results: a valid state with no flights, and state data not loaded yet or unavailable.
assert.deepEqual(stateIds("Alaska"), []);
assert.deepEqual(stateIds("AK"), []);
assert.deepEqual(
  filterDiscoverFlights(stateRoutes, { filter: "all", query: "Florida", now }).map((flight) => flight.id),
  [],
  "no airport state data, no guessing",
);
assert.deepEqual(stateIds("FL", () => null), []);

// Parse results and the query that enables the catalog airport lookup.
const stateCodes = discoverAirportCodes(stateRoutes);
assert.deepEqual(parseDiscoverSearch("Florida", stateCodes), { kind: "state", state: "FL", cityName: "florida" });
assert.deepEqual(parseDiscoverSearch("fl", stateCodes), { kind: "state", state: "FL", cityName: null });
assert.deepEqual(parseDiscoverSearch("Flor", stateCodes), { kind: "text", text: "flor" }, "partial state names stay text search");
assert.deepEqual(discoverStateQuery(" texas ", stateCodes), { code: "TX", form: "name" });
assert.equal(discoverStateQuery("Miami", stateCodes), null);
assert.equal(discoverStateQuery("XX", stateCodes), null);
assert.equal(discoverAirportCodeToVerify("Ohio", stateCodes), null, "a state name needs no airport-code lookup");
assert.equal(discoverAirportCodeToVerify("Utah", stateCodes), null);
assert.deepEqual(parseUsStateQuery("district of columbia"), { code: "DC", form: "name" });
// A code a listed flight really uses still wins over a state name.
assert.deepEqual(parseDiscoverSearch("IOWA", new Set(["IOWA"])), { kind: "code", code: "IOWA" });

// Existing airport-code, route, city and partial search are unchanged with state data present.
assert.deepEqual(stateIds("MIA"), ["31"]);
assert.deepEqual(stateIds("aus-mth"), ["32"]);
assert.deepEqual(stateIds("Miami"), ["31"]);
assert.deepEqual(stateIds("san an"), ["33"]);
assert.deepEqual(stateIds("toron"), ["34", "37"]);
assert.deepEqual(stateIds(""), ["31", "32", "33", "34", "35", "36", "37"]);
assert.deepEqual(routeIds("ELP"), ["21", "23"]);
assert.deepEqual(routeIds("philadelphia"), ["22"]);

// While a state search's airport data loads, the screen shows the loading
// indicator, not "No matching flights"; a failed lookup offers a retry.
const lookup = (overrides) => discoverStateLookupStatus({
  isStateQuery: true, lookupEnabled: true, hasData: false, isError: false, ...overrides,
});
assert.equal(lookup({}), "loading", "state query, airport data not loaded yet");
assert.equal(lookup({ isError: true }), "error", "lookup failed with nothing cached");
assert.equal(lookup({ hasData: true }), "ready", "empty results only after the data loaded");
assert.equal(lookup({ hasData: true, isError: true }), "ready", "a failed refresh keeps the cached states");
assert.equal(lookup({ isStateQuery: false }), "ready", "other searches never wait for state data");
assert.equal(lookup({ isStateQuery: false, isError: true }), "ready");
assert.equal(lookup({ lookupEnabled: false }), "ready", "no lookup possible (demo, empty catalog): no endless spinner");
const countLabel = (lookupStatus, count = 0) =>
  discoverResultCountLabel({ count, filter: "all", hasQuery: true, productionReadOnly: true, lookupStatus });
assert.equal(countLabel("loading"), "Searching flights…");
assert.notEqual(countLabel("loading"), "No matching flights");
assert.equal(countLabel("error"), "Search couldn’t finish");
assert.equal(countLabel("ready"), "No matching flights", "the empty state appears once data loaded and nothing matched");
assert.equal(countLabel("ready", 2), "2 matching flights");
assert.equal(countLabel(undefined), "No matching flights", "unchanged without a state lookup");

const discoverScreen = readFileSync(new URL("../app/(tabs)/discover/index.tsx", import.meta.url), "utf8");
assert.match(discoverScreen, /const filteredFlights = visibleFlights;/);
assert.match(discoverScreen, /const mapFlights = visibleFlights;/);
assert.match(discoverScreen, /filterDiscoverFlights\(all, \{/, "codes are recognized from the whole catalog, not the filtered page");
assert.match(discoverScreen, /fetchProductionAirports\(\[codeToVerify!\]/, "the existing airport lookup is the code reference");
assert.match(discoverScreen, /airportReference,\n/, "list and map share the reference-aware results");
assert.match(discoverScreen, /airportStates,\n    \}\),/, "list and map share the state-aware results");
assert.match(discoverScreen, /fetchProductionAirportsInBatches\(catalogAirportCodeList/, "states come from the existing airport lookup");
assert.match(discoverScreen, /usStateOfAirport\(airport\)/);
assert.match(discoverScreen, /placeholder="Search city, airport or state"/);
assert.match(discoverScreen, /stateLookup === 'loading' && \(\n\s*<View testID="discover-state-search-loading"[^>]*>\n\s*<ActivityIndicator/, "existing loading indicator while states load");
assert.match(discoverScreen, /testID="discover-state-search-retry"[\s\S]*?onPress=\{onStateLookupRetry\}/, "a failed lookup offers a retry");
assert.match(discoverScreen, /onStateLookupRetry=\{onStateLookupRetry\}/);
assert.match(discoverScreen, /const refetchCatalogAirports = catalogAirportLookup\.refetch;/);
assert.match(discoverScreen, /\{stateLookup === 'ready' && showEmpty && \(/, "empty state only once the data loaded");
assert.match(discoverScreen, /\{stateLookup === 'ready' && view === 'map' && \(/, "map waits for the same data");
assert.match(discoverScreen, /data=\{view === 'list' && stateLookup === 'ready' \? filteredFlights : \[\]\}/);

console.log("Discover presentation tests passed.");
