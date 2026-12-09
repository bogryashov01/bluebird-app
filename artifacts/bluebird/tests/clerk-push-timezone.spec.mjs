import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  acceptPushTimeZone,
  considerPushResponse,
  flushQueuedPushResponse,
  readDeviceTimeZone,
  resolveClerkPushHref,
} from "../scripts/.clerk-push-timezone-notifications.test.mjs";
import { registerClerkPushToken } from "../scripts/.clerk-push-timezone-registration.test.mjs";
import {
  initialPushRegistrationState,
  needsPushRegistration,
  syncPushRegistration,
} from "../scripts/.clerk-push-timezone-sync.test.mjs";
import { confirmClerkPushDestination } from "../scripts/.clerk-push-timezone-destination.test.mjs";

const projectRoot = resolve(import.meta.dirname, "..");
const read = (path) => readFileSync(resolve(projectRoot, path), "utf8");
const BASE = "https://bluebirdjets.com/api";
const TOKEN = "ExponentPushToken[deviceTokenExample123]";
const ROTATED = "ExponentPushToken[rotatedToken456]";
const NY = "America/New_York";
const KYIV = "Europe/Kyiv";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Mock POST /me/push-tokens. `respond(body, call)` returns a Response or throws (network failure). */
function mockServer(respond) {
  const calls = [];
  const fetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: init.method, body, auth: init.headers.Authorization ?? init.headers.authorization });
    return respond(body, calls.length);
  };
  return { calls, fetcher };
}
const newApi = () => mockServer((body) =>
  "timeZone" in body && acceptPushTimeZone(body.timeZone) === null
    ? json({ error: "Invalid time zone", code: "invalid_time_zone" }, 400)
    : json({ registered: true }));
// Production before the timezone release, if it validates strictly and rejects unknown fields.
const strictLegacyApi = () => mockServer((body) =>
  Object.keys(body).some((key) => key !== "token")
    ? json({ error: "Invalid body", code: "invalid_body" }, 400)
    : json({ registered: true }));
// Production before the timezone release, if it ignores unknown fields.
const lenientLegacyApi = () => mockServer(() => json({ registered: true }));

function client(server, { user = "user_a", getAccessToken } = {}) {
  return {
    register: ({ token, timeZone }) => registerClerkPushToken({
      enabled: true,
      nativeAuthTest: false,
      environment: "production",
      baseUrl: BASE,
      token,
      timeZone,
      getAccessToken: getAccessToken ?? (async () => `jwt_${user}`),
      fetcher: server.fetcher,
    }),
    isCurrent: () => true,
  };
}
const target = (overrides = {}) => ({ clerkUserId: "user_a", token: TOKEN, timeZone: NY, ...overrides });

test("device timezone: a valid IANA zone is read; failures are omitted, never guessed", () => {
  assert.equal(readDeviceTimeZone(() => NY), NY);
  assert.equal(readDeviceTimeZone(() => "Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(readDeviceTimeZone(() => "America/Argentina/Buenos_Aires"), "America/Argentina/Buenos_Aires");
  assert.equal(typeof readDeviceTimeZone(), "string", "the default reader uses Intl.DateTimeFormat().resolvedOptions()");
  for (const bad of [undefined, null, "", " ", ` ${NY}`, "Not/AZone", "America/New York", 42, "x".repeat(101), "UTC", "Etc/UTC", "GMT"]) {
    assert.equal(readDeviceTimeZone(() => bad), null, JSON.stringify(bad));
  }
  assert.equal(readDeviceTimeZone(() => { throw new Error("Intl unavailable"); }), null);
  const runtime = read("lib/clerkPushRuntime.ts") + read("lib/clerkPushNotifications.ts");
  assert.match(runtime, /Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/);
  assert.doesNotMatch(runtime, /expo-location|getCurrentPositionAsync|requestForegroundPermissionsAsync/);
});

test("initial registration sends the token with a valid IANA zone and records only a confirmed success", async () => {
  const server = newApi();
  const { state, outcome } = await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
  assert.equal(outcome, "registered");
  assert.equal(server.calls.length, 1);
  assert.deepEqual(server.calls[0], {
    url: `${BASE}/me/push-tokens`,
    method: "POST",
    body: { token: TOKEN, timeZone: NY },
    auth: "Bearer jwt_user_a",
  });
  assert.deepEqual(state.record, { clerkUserId: "user_a", token: TOKEN, timeZone: NY });
  // No duplicate request on the next launch-time, foreground or zone check.
  const again = await syncPushRegistration(state, target(), client(server));
  assert.equal(again.outcome, "unchanged");
  assert.equal(server.calls.length, 1);

  // { registered: false } or any other body is not success.
  const unconfirmed = mockServer(() => json({ registered: false }));
  const result = await syncPushRegistration(initialPushRegistrationState(), target(), client(unconfirmed));
  assert.equal(result.outcome, "failed");
  assert.equal(result.state.record, null);
});

test("an existing token registered before the update sends its zone on the first launch after updating", async () => {
  // The server already holds TOKEN without a zone; the record is in memory only, so a new launch starts empty.
  const server = newApi();
  const afterUpdate = initialPushRegistrationState();
  assert.equal(needsPushRegistration(afterUpdate, target()), true);
  const { state } = await syncPushRegistration(afterUpdate, target(), client(server));
  assert.deepEqual(server.calls.map((call) => call.body), [{ token: TOKEN, timeZone: NY }]);
  assert.equal(state.record.timeZone, NY);
  assert.match(read("lib/clerkPushRuntime.ts"), /let registrationState = initialPushRegistrationState\(\);/);
  assert.doesNotMatch(read("lib/clerkPushRuntime.ts"), /AsyncStorage|SecureStore/);
});

test("a timezone change re-registers the same token with the new zone", async () => {
  const server = newApi();
  let { state } = await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
  assert.equal(needsPushRegistration(state, target({ timeZone: KYIV })), true);
  ({ state } = await syncPushRegistration(state, target({ timeZone: KYIV }), client(server)));
  assert.deepEqual(server.calls.map((call) => call.body), [
    { token: TOKEN, timeZone: NY },
    { token: TOKEN, timeZone: KYIV },
  ]);
  assert.equal(state.record.timeZone, KYIV);
  assert.equal((await syncPushRegistration(state, target({ timeZone: KYIV }), client(server))).outcome, "unchanged");
});

test("token rotation registers the new Expo token with the current zone", async () => {
  const server = newApi();
  let { state } = await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
  ({ state } = await syncPushRegistration(state, target({ token: ROTATED }), client(server)));
  assert.deepEqual(server.calls[1].body, { token: ROTATED, timeZone: NY });
  assert.deepEqual(state.record, { clerkUserId: "user_a", token: ROTATED, timeZone: NY });
  const coordinator = read("components/ClerkPushCoordinator.tsx");
  assert.match(coordinator, /Notifications\.addPushTokenListener\(\(\) => \{\n\s*void syncClerkPushToken\(\);/);
  assert.match(coordinator, /tokenRotation\.remove\(\)/);
});

test("a missing or invalid zone omits the field and keeps the server's stored zone", async () => {
  const server = newApi();
  let { state } = await syncPushRegistration(initialPushRegistrationState(), target({ timeZone: null }), client(server));
  assert.deepEqual(server.calls[0].body, { token: TOKEN });
  assert.deepEqual(Object.keys(server.calls[0].body), ["token"], "no null, empty or UTC placeholder");
  assert.equal(state.record.timeZone, null);
  // The same token with an unknown zone needs no request; a later valid zone does.
  assert.equal(needsPushRegistration(state, target({ timeZone: null })), false);
  ({ state } = await syncPushRegistration(state, target(), client(server)));
  assert.deepEqual(server.calls[1].body, { token: TOKEN, timeZone: NY });
  // Detection failing later does not resend or erase the stored zone.
  const later = await syncPushRegistration(state, target({ timeZone: null }), client(server));
  assert.equal(later.outcome, "unchanged");
  assert.equal(later.state.record.timeZone, NY);

  // The transport itself drops invalid values, whatever the caller passes.
  for (const timeZone of [null, undefined, "", "UTC", "Bad/Zone", "x".repeat(101)]) {
    const direct = newApi();
    await registerClerkPushToken({ enabled: true, nativeAuthTest: false, environment: "production", baseUrl: BASE, token: TOKEN, timeZone, getAccessToken: async () => "jwt", fetcher: direct.fetcher });
    assert.deepEqual(direct.calls[0].body, { token: TOKEN }, JSON.stringify(timeZone));
  }
});

test("invalid_time_zone retries without the field and does not resend that zone", async () => {
  // A zone the device accepts but the server rejects.
  const server = mockServer((body) => body.timeZone === NY
    ? json({ error: "Invalid time zone", code: "invalid_time_zone" }, 400)
    : json({ registered: true }));
  let { state, outcome } = await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
  assert.equal(outcome, "registered");
  assert.deepEqual(server.calls.map((call) => call.body), [{ token: TOKEN, timeZone: NY }, { token: TOKEN }]);
  assert.equal(state.rejectedTimeZone, NY);
  assert.equal(state.timeZoneUnsupported, false, "the API supports zones, just not that one");
  assert.equal((await syncPushRegistration(state, target(), client(server))).outcome, "unchanged");
  ({ state } = await syncPushRegistration(state, target({ timeZone: KYIV }), client(server)));
  assert.deepEqual(server.calls.at(-1).body, { token: TOKEN, timeZone: KYIV }, "a new device zone is sent");
});

test("failed registration is not recorded and the next trigger retries", async () => {
  let online = false;
  const server = mockServer(() => {
    if (!online) throw new TypeError("Network request failed");
    return json({ registered: true });
  });
  let { state, outcome } = await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
  assert.equal(outcome, "failed");
  assert.equal(state.record, null);
  assert.equal(needsPushRegistration(state, target()), true);
  online = true;
  ({ state, outcome } = await syncPushRegistration(state, target(), client(server)));
  assert.equal(outcome, "registered");
  assert.deepEqual(server.calls.at(-1).body, { token: TOKEN, timeZone: NY });

  // A failed zone update keeps the confirmed record and retries later.
  const flaky = mockServer((body, n) => (n === 2 ? json({ error: "x" }, 503) : json({ registered: true })));
  let next = await syncPushRegistration(initialPushRegistrationState(), target(), client(flaky));
  next = await syncPushRegistration(next.state, target({ timeZone: KYIV }), client(flaky));
  assert.equal(next.outcome, "failed");
  assert.equal(next.state.record.timeZone, NY);
  next = await syncPushRegistration(next.state, target({ timeZone: KYIV }), client(flaky));
  assert.equal(next.state.record.timeZone, KYIV);
  // A 5xx is not a compatibility signal: the zone stays enabled.
  assert.equal(next.state.timeZoneUnsupported, false);
  const coordinator = read("components/ClerkPushCoordinator.tsx");
  assert.match(coordinator, /refreshClerkPushPermission\(\)\.then\(\(\) => syncClerkPushToken\(\)\)/, "foreground retries");
});

test("account switching: a stale response is discarded and never authenticates as the next account", async () => {
  let activeUser = "user_a";
  const server = newApi();
  const deps = {
    ...client(server),
    register: async (input) => {
      const result = await client(server).register(input);
      activeUser = "user_b"; // the member switched accounts while the request was in flight
      return result;
    },
    isCurrent: (owner) => owner.clerkUserId === activeUser,
  };
  const start = initialPushRegistrationState();
  const { state, outcome } = await syncPushRegistration(start, target(), deps);
  assert.equal(outcome, "stale");
  assert.equal(state, start, "nothing is recorded for the previous account");
  // user_b then registers the same device for itself.
  const b = await syncPushRegistration(state, target({ clerkUserId: "user_b" }), client(server, { user: "user_b" }));
  assert.equal(b.outcome, "registered");
  assert.equal(server.calls.at(-1).auth, "Bearer jwt_user_b");

  // A request whose account changed before headers were prepared sends nothing.
  const guarded = newApi();
  const result = await registerClerkPushToken({ enabled: true, nativeAuthTest: false, environment: "production", baseUrl: BASE, token: TOKEN, timeZone: NY, getAccessToken: async () => null, fetcher: guarded.fetcher });
  assert.equal(result.kind, "unavailable");
  assert.equal(guarded.calls.length, 0);

  const runtime = read("lib/clerkPushRuntime.ts");
  assert.match(runtime, /session\.clerkUserId === requestedUserId \? reader\(\) : Promise\.resolve\(null\)/);
  assert.match(runtime, /session\.clerkUserId === owner\.clerkUserId && held\?\.token === owner\.token/);
});

test("sign-out and account deletion still revoke the held token after any in-flight registration", () => {
  const runtime = read("lib/clerkPushRuntime.ts");
  const revoke = runtime.slice(runtime.indexOf("export async function revokeHeldClerkPushToken"));
  const awaitPending = revoke.indexOf("await pendingRegistration.catch");
  const deleteCall = revoke.indexOf("await revokeClerkPushToken(");
  assert.ok(awaitPending > 0 && deleteCall > awaitPending, "DELETE waits for the in-flight POST");
  assert.match(revoke, /registrationState = \{ \.\.\.registrationState, record: null \}/);
  const auth = read("context/AuthContext.tsx");
  const clerkSignOut = auth.slice(auth.indexOf("const signOut"), auth.indexOf("await clerkSession?.signOut()"));
  assert.match(clerkSignOut, /await revokeHeldClerkPushToken\(\)/);
  assert.match(read("lib/clerkPushRegistration.ts"), /const timeZone = action === 'register' \? acceptPushTimeZone\(input\.timeZone\) : null;/, "DELETE sends only the token");
});

test("backward compatibility with the Production API deployed before the timezone release", async () => {
  // Strict legacy API: rejects the unknown field with 400 → one retry without it, then no more zone requests.
  const strict = strictLegacyApi();
  let { state, outcome } = await syncPushRegistration(initialPushRegistrationState(), target(), client(strict));
  assert.equal(outcome, "registered");
  assert.deepEqual(strict.calls.map((call) => call.body), [{ token: TOKEN, timeZone: NY }, { token: TOKEN }]);
  assert.equal(state.timeZoneUnsupported, true);
  assert.equal((await syncPushRegistration(state, target({ timeZone: KYIV }), client(strict))).outcome, "unchanged");
  ({ state } = await syncPushRegistration(state, target({ token: ROTATED, timeZone: KYIV }), client(strict)));
  assert.deepEqual(strict.calls.at(-1).body, { token: ROTATED }, "rotation still registers, without the field");
  assert.equal(strict.calls.length, 3);

  // Lenient legacy API: ignores the field → one request, exactly as before.
  const lenient = lenientLegacyApi();
  const accepted = await syncPushRegistration(initialPushRegistrationState(), target(), client(lenient));
  assert.equal(accepted.outcome, "registered");
  assert.equal(lenient.calls.length, 1);

  // A 400 that also rejects the token alone is not about the zone: the field is not disabled.
  const badToken = mockServer(() => json({ error: "Invalid token", code: "invalid_token" }, 400));
  const rejected = await syncPushRegistration(initialPushRegistrationState(), target(), client(badToken));
  assert.equal(rejected.outcome, "failed");
  assert.equal(rejected.state.timeZoneUnsupported, false);
  assert.equal(badToken.calls.length, 2);

  // 401/403/5xx are never retried without the field.
  for (const status of [401, 403, 500]) {
    const server = mockServer(() => json({ error: "x" }, status));
    await syncPushRegistration(initialPushRegistrationState(), target(), client(server));
    assert.equal(server.calls.length, 1, `HTTP ${status}`);
  }
  // Same route and base URL as before: no switch to a development API.
  assert.equal(strict.calls[0].url, "https://bluebirdjets.com/api/me/push-tokens");
});

const flightPush = (flightId = 314) => ({ v: 1, type: "flight.published", navigation: { screen: "flight", flightId } });
const discoverPush = { v: 1, type: "flight.published", navigation: { screen: "discover" } };

test("individual flight notification opens Flight Details after an authenticated read", async () => {
  const resolved = resolveClerkPushHref(flightPush(), "user_a");
  assert.deepEqual(resolved.href, { pathname: "/flight/[id]", params: { id: "314" } });
  assert.deepEqual(resolved.accountCheck, { kind: "flight", flightId: 314 });
  assert.deepEqual(resolved.unavailableHref, { pathname: "/(tabs)/discover" });
  assert.deepEqual(resolveClerkPushHref({ data: flightPush() }, "user_a").href, resolved.href, "Expo nests data");

  const requests = [];
  const flightApi = (status) => async (url, init) => {
    requests.push({ url, auth: init.headers.Authorization });
    return status === 200
      ? json({ id: 314, status: "published", originAirport: "ELP", destinationAirport: "VNY", departureTime: "2026-12-10T14:21:00.000Z" })
      : json({ error: "Not found" }, status);
  };
  const confirm = (status) => confirmClerkPushDestination({
    check: resolved.accountCheck,
    environment: "production",
    baseUrl: BASE,
    getAccessToken: async () => "jwt_user_a",
    fetcher: flightApi(status),
  });
  assert.equal(await confirm(200), true);
  assert.deepEqual(requests[0], { url: `${BASE}/empty-legs/314`, auth: "Bearer jwt_user_a" });
  assert.equal(await confirm(404), false, "an unavailable flight is not opened");
  const coordinator = read("components/ClerkPushCoordinator.tsx");
  assert.match(coordinator, /if \(decision\.unavailableHref\) \{\n\s*router\.push\(decision\.unavailableHref\);/, "falls back to Discover");
});

test("aggregated notification opens the Discover tab", () => {
  const resolved = resolveClerkPushHref(discoverPush, "user_a");
  assert.deepEqual(resolved.href, { pathname: "/(tabs)/discover" });
  assert.deepEqual(resolved.accountCheck, { kind: "session" });
  assert.deepEqual(resolveClerkPushHref({ ...discoverPush, navigation: { screen: "discover", count: 3 } }, "user_a").href, { pathname: "/(tabs)/discover" });
  const decision = considerPushResponse({ responseId: "agg-1", payload: discoverPush, activeUserId: "user_a", navigationReady: true, consumedIds: [], queued: null });
  assert.equal(decision.outcome, "navigated");
  assert.deepEqual(decision.href, { pathname: "/(tabs)/discover" });
  assert.equal(considerPushResponse({ responseId: "agg-1", payload: discoverPush, activeUserId: "user_a", navigationReady: true, consumedIds: decision.consumedIds, queued: null }).outcome, "duplicate");
});

test("cold start: a tap before authentication waits, then opens after Clerk is ready", () => {
  for (const [responseId, payload, href] of [
    ["cold-flight", flightPush(), { pathname: "/flight/[id]", params: { id: "314" } }],
    ["cold-discover", discoverPush, { pathname: "/(tabs)/discover" }],
  ]) {
    const pending = considerPushResponse({ responseId, payload, activeUserId: null, navigationReady: false, consumedIds: [], queued: null });
    assert.equal(pending.outcome, "pending");
    assert.equal(pending.href, null);
    const stillWaiting = flushQueuedPushResponse({ queued: pending.queued, activeUserId: "user_a", navigationReady: false, consumedIds: pending.consumedIds });
    assert.equal(stillWaiting.outcome, "pending", "member resolution not finished yet");
    const opened = flushQueuedPushResponse({ queued: stillWaiting.queued, activeUserId: "user_a", navigationReady: true, consumedIds: stillWaiting.consumedIds });
    assert.equal(opened.outcome, "navigated");
    assert.deepEqual(opened.href, href);
  }
  // A tap bound to one account is never opened for another.
  const bound = considerPushResponse({ responseId: "bound", payload: discoverPush, activeUserId: "user_a", navigationReady: false, consumedIds: [], queued: null });
  assert.equal(flushQueuedPushResponse({ queued: bound.queued, activeUserId: "user_b", navigationReady: true, consumedIds: [] }).outcome, "account-mismatch");
  // Running, background and cold start share the one existing response listener.
  const coordinator = read("components/ClerkPushCoordinator.tsx");
  assert.equal(coordinator.match(/addNotificationResponseReceivedListener/g).length, 1);
  assert.equal(coordinator.match(/getLastNotificationResponse\(\)/g).length, 2);
});

test("malformed notification payloads do not navigate", () => {
  const malformed = [
    null,
    "flight.published",
    [],
    { v: 2, type: "flight.published", navigation: { screen: "discover" } },
    { v: "1", type: "flight.published", navigation: { screen: "discover" } },
    { v: 1, type: "flight.published" },
    { v: 1, type: "flight.published", navigation: null },
    { v: 1, type: "flight.published", navigation: ["discover"] },
    { v: 1, type: "flight.published", navigation: { screen: "Discover" } },
    { v: 1, type: "flight.published", navigation: { screen: "trips" } },
    { v: 1, type: "flight.published", navigation: { screen: "flight" } },
    { v: 1, type: "flight.published", navigation: { screen: "flight", flightId: "abc" } },
    { v: 1, type: "flight.published", navigation: { screen: "flight", flightId: -4 } },
    { v: 1, type: "flight.published", navigation: { screen: "flight", flightId: 1.5 } },
    { v: 1, type: "flight.published", navigation: { screen: "flight", flightId: "9007199254740993" } },
    { v: 1, type: "message.created", navigation: { screen: "discover" } },
    { v: 1, type: "queue.updated", navigation: { screen: "discover" } },
    { v: 1, type: "flight.unknown", navigation: { screen: "discover" } },
    { v: 1, type: "flight.published", navigation: { screen: "discover" }, clerkUserId: "user_b" },
  ];
  for (const payload of malformed) {
    const resolved = resolveClerkPushHref(payload, "user_a");
    assert.ok("reason" in resolved, JSON.stringify(payload));
    const decision = considerPushResponse({ responseId: "bad", payload, activeUserId: "user_a", navigationReady: true, consumedIds: [], queued: null });
    assert.equal(decision.href, null, JSON.stringify(payload));
  }
});

test("the app does not implement quiet hours or local scheduling", () => {
  for (const path of ["lib/clerkPushRuntime.ts", "lib/clerkPushRegistrationSync.ts", "components/ClerkPushCoordinator.tsx"]) {
    const source = read(path);
    assert.doesNotMatch(source, /quiet|scheduleNotificationAsync|setTimeout\(.*present/i, path);
  }
});
