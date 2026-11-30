import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";
import { queueAcknowledgementsComplete } from "../scripts/.queue-acknowledgements.test.mjs";
import {
  QUEUE_MEMBERSHIP_REQUIRED_COPY,
  isMembershipRequiredFailure,
  membershipRecordActive,
  queueMembershipGate,
  canReadJoinFlightQueue,
  canSubmitProductionQueueJoin,
  joinFlightConfirmNote,
  joinFlightPassNote,
  JOIN_FLIGHT_CONFIRM_UNAVAILABLE,
  JOIN_FLIGHT_PASS_NOTE,
  formatInternationalPassPrice,
  formatQueueClosingTime,
  readInternationalUnlimited,
  joinFlightDisclosures,
  joinFlightQueueCountLabel,
  joinFlightQueuePositionLabel,
  joinFlightRefreshTargets,
  joinFlightRouteParams,
  JOIN_FLIGHT_QUEUE_FOOTNOTE,
  parseJoinFlightDisplay,
  prepareProductionQueueJoinBody,
  presentJoinFlightFailure,
  presentJoinFlightQueuePanel,
  presentQueueCloseCountdown,
  presentVerifiedQueueJoinSuccess,
  compareAirportCountries,
  presentAirportCountryRead,
  productionInternationalJoinStep,
  queueJoinSuccessModel,
  presentJoinedLineSkip,
  presentQueueSkipConfirmedMessage,
  presentQueueSkipFailure,
  presentQueueSkipLineOffer,
  QUEUE_LINE_SKIPPED,
  QUEUE_SKIP_BALANCE_UNAVAILABLE,
  QUEUE_SKIP_NONE,
  QUEUE_SKIP_NOTE,
  queueRosterLabel,
  reviewProductionQueueJoin,
  shouldRefreshAfterJoin,
} from "../scripts/.join-flight-presentation.test.mjs";

const projectRoot = resolve(import.meta.dirname, "..");

const flight = {
  fromAirport: "DAL",
  toAirport: "SFO",
  fromCity: "Dallas",
  toCity: "San Francisco",
  departureDate: "2026-11-01",
  departureTime: "10:00",
  aircraftType: "Citation Latitude",
  aircraftTypeName: null,
  international: false,
  status: "published",
};

const verifiedEntry = {
  emptyLegId: 42,
  joinedAt: "2026-10-27T00:00:00.000Z",
  position: 3,
  queueCount: 11,
  memberQueueCount: 4,
  userInQueue: true,
  userTier: "base",
  userHasLineSkip: false,
  userHasInternationalPass: false,
};

test("the prepared join screen cannot submit a production queue request", () => {
  assert.equal(canSubmitProductionQueueJoin(), false);
  const readiness = readFileSync(resolve(projectRoot, "lib/productionQueueReadiness.ts"), "utf8");
  assert.match(readiness, /deployedMainService: false/);
  assert.match(readiness, /trustedSkipLineCreditSource: false/);
  const policy = readFileSync(resolve(projectRoot, "lib/nativeAuthTestPolicy.ts"), "utf8");
  assert.match(policy, /'\/api\/me\/referrals'/);
  assert.match(policy, /EMPTY_LEG_QUEUE_PATH = \/\^\\\/api\\\/empty-legs\\\/\(\[1-9\]\\d\*\)\\\/queue\$\//);
  assert.doesNotMatch(policy, /skip-line|winner|passengers/);
  const hook = readFileSync(resolve(projectRoot, "lib/useJoinFlightQueueRead.ts"), "utf8");
  const confirmation = readFileSync(resolve(projectRoot, "components/QueueJoinConfirmation.tsx"), "utf8");
  assert.match(hook, /createProductionQueueActions\(api\.authenticated\)\.read\(/);
  assert.match(confirmation, /disabled=\{\(!canSubmitProductionQueueJoin\(\) && !demoEnabled\) \|\| submitting\}/);
  assert.match(confirmation, /if \(decision\.status === 'ready'\)/);
  assert.match(confirmation, /onJoin\?\.\(consent, creditConfirmed\)/);
  assert.doesNotMatch(hook, /\.join\(|\.leave\(|\.skipLine\(|getMembership|joinEmptyLegQueue|leaveEmptyLegQueue|confirmEmptyLegWinner|declineEmptyLegWinner/);
  assert.doesNotMatch(confirmation, /joinEmptyLegQueue|leaveEmptyLegQueue|skipLine|getMembership|fetch\(|useMutation/);
  assert.equal(joinFlightConfirmNote(false), JOIN_FLIGHT_CONFIRM_UNAVAILABLE);
  assert.equal(joinFlightConfirmNote(true), "DEMO — No real queue entry will be created.");
  assert.equal(joinFlightPassNote(), JOIN_FLIGHT_PASS_NOTE);
  assert.match(joinFlightPassNote(), /nothing is sent/);
  assert.match(confirmation, /decision\.status === 'consent-required'/);
  assert.match(readFileSync(resolve(projectRoot, "app/flight/join.tsx"), "utf8"), /demo\.enabled && !productionMemberData && !canSubmitProductionQueueJoin\(\)/);
});

test("confirmation copy explains the queue without prices or invented eligibility", () => {
  const domestic = joinFlightDisclosures(false).join("\n");
  assert.match(domestic, /does not create a confirmed booking/);
  assert.match(domestic, /does not guarantee a seat/);
  assert.match(domestic, /active membership and a complete profile are required/);
  assert.match(domestic, /does not check either one/);
  assert.match(domestic, /does not use a credit or start a payment/);
  assert.doesNotMatch(domestic, /international|\$|fee/);

  const international = joinFlightDisclosures(true).join("\n");
  assert.match(international, /This flight is international/);
  assert.match(international, /No fee is shown here/);
  assert.doesNotMatch(international, /\$|\d+\s*(?:USD|dollars)/);

  const unknown = joinFlightDisclosures(null).join("\n");
  assert.match(unknown, /international status is not confirmed/);
  assert.doesNotMatch(unknown, /\$/);
});

test("route params carry loaded flight facts and ignore forged queue results", () => {
  const params = joinFlightRouteParams(42, flight);
  assert.deepEqual(params, {
    flightId: "42",
    from: "DAL",
    to: "SFO",
    fromCity: "Dallas",
    toCity: "San Francisco",
    departureDate: "2026-11-01",
    departureTime: "10:00",
    aircraft: "Citation Latitude",
    international: "0",
    flightStatus: "published",
  });
  assert.equal(joinFlightRouteParams(42, { ...flight, status: "available" }).flightStatus, "");
  assert.equal(canReadJoinFlightQueue("published"), true);
  assert.equal(canReadJoinFlightQueue(null), false);
  assert.equal("position" in params, false);
  assert.equal("queueCount" in params, false);
  assert.deepEqual(joinFlightRouteParams(0, flight), {});

  const parsed = parseJoinFlightDisplay({
    ...params,
    position: "7",
    totalInQueue: "23",
    price: "2000",
  });
  assert.equal(parsed.flightId, 42);
  assert.equal(parsed.fromAirport, "DAL");
  assert.equal(parsed.international, false);
  assert.equal(parsed.flightStatus, "published");
  assert.equal(parseJoinFlightDisplay({ ...params, flightStatus: "available" }).flightStatus, null);
  assert.equal("position" in parsed, false);
  assert.equal(parseJoinFlightDisplay({ flightId: "0", from: "DAL" }), null);
  assert.equal(parseJoinFlightDisplay({ flightId: "42", from: "not a code", international: "" }).fromAirport, null);
  assert.equal(parseJoinFlightDisplay({ flightId: "42", international: "" }).international, null);
});

test("queue read display uses participant count and viewer position without seat or eligibility claims", () => {
  const waiting = {
    entries: [
      { position: 1, initials: "AA", tier: "base", hasLineSkip: false, isViewer: false },
      { position: 2, initials: "BB", tier: "plus", hasLineSkip: false, isViewer: true },
    ],
    viewer: { status: "in-queue", position: 2 },
  };
  const panel = presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: false,
    read: waiting,
  });
  assert.deepEqual(panel, {
    kind: "participants",
    participantCount: 2,
    viewerPosition: 2,
    rows: waiting.entries,
  });
  assert.equal(joinFlightQueueCountLabel(2), "2 people are in this queue.");
  assert.equal(joinFlightQueuePositionLabel(2), "Your position is #2.");
  assert.doesNotMatch(joinFlightQueueCountLabel(2), /seat|eligible/i);
  assert.match(JOIN_FLIGHT_QUEUE_FOOTNOTE, /isn’t seats available/);
  assert.match(JOIN_FLIGHT_QUEUE_FOOTNOTE, /doesn’t mean you can join yet/);

  assert.deepEqual(presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: false,
    read: { entries: [], viewer: { status: "not-in-queue" } },
  }), { kind: "empty" });
  assert.equal(presentJoinFlightQueuePanel({
    flightStatus: null,
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: false,
    read: waiting,
  }).kind, "not-published");
  assert.equal(presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: true,
    read: waiting,
  }).kind, "unavailable");
  assert.equal(presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: true,
    unauthorized: true,
    read: waiting,
  }).kind, "unauthorized");

  const watching = presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: false,
    read: {
      entries: [
        { position: 2, initials: "ZZ", tier: "free", hasLineSkip: false, isViewer: false },
        { position: 1, initials: "AA", tier: "plus", hasLineSkip: true, isViewer: false },
      ],
      viewer: { status: "not-in-queue" },
    },
  });
  assert.equal(watching.kind, "participants");
  assert.equal(watching.viewerPosition, null);
  assert.deepEqual(watching.rows.map((row) => row.position), [1, 2]);
  assert.equal(watching.rows[0].hasLineSkip, true);
  assert.equal(watching.rows.some((row) => row.isViewer), false);
  assert.equal(watching.rows[0].connectionTargetReference, undefined);
  const referenced = presentJoinFlightQueuePanel({
    flightStatus: "published",
    sessionReady: true,
    signedIn: true,
    loading: false,
    failed: false,
    read: {
      entries: [
        {
          position: 1,
          initials: "AM",
          tier: "plus",
          hasLineSkip: false,
          isViewer: true,
          displayName: "Alex Morgan",
        },
        {
          position: 2,
          initials: "BM",
          tier: "base",
          hasLineSkip: false,
          isViewer: false,
          connectionTargetReference: "8f99b61f-5c0b-44e9-93bf-55fbb2a0b925",
        },
      ],
      viewer: { status: "in-queue", position: 1 },
    },
  });
  assert.equal(referenced.kind, "participants");
  assert.equal(referenced.rows[0].connectionTargetReference, undefined);
  assert.equal(referenced.rows[0].displayName, "Alex Morgan");
  assert.equal(referenced.rows[1].connectionTargetReference, "8f99b61f-5c0b-44e9-93bf-55fbb2a0b925");
  assert.equal(referenced.rows[1].displayName, undefined);
  assert.equal(JSON.stringify(referenced).includes("user_"), false);
  assert.equal(JSON.stringify(watching).includes("seat"), false);
});

test("success fields come only from a validated queue response and stay hidden while the gate is closed", () => {
  assert.deepEqual(queueJoinSuccessModel(42, verifiedEntry), {
    flightId: 42,
    position: 3,
    participantCount: 11,
    lineSkipApplied: false,
  });
  assert.equal(queueJoinSuccessModel(42, { ...verifiedEntry, position: 1, userHasLineSkip: false })?.lineSkipApplied, false);
  assert.equal(queueJoinSuccessModel(42, { ...verifiedEntry, userHasLineSkip: true })?.lineSkipApplied, true);
  assert.equal(queueJoinSuccessModel(99, verifiedEntry), null);
  assert.equal(queueJoinSuccessModel(42, { ...verifiedEntry, userInQueue: false }), null);
  assert.equal(queueJoinSuccessModel(42, { ...verifiedEntry, position: 0 }), null);
  assert.equal(queueJoinSuccessModel(42, { ...verifiedEntry, queueCount: 2 }), null);
  assert.equal(presentVerifiedQueueJoinSuccess(42, verifiedEntry), null);
  assert.equal(presentVerifiedQueueJoinSuccess(42, null), null);
});

test("the join screens do not call queue, payment, or membership mutations", () => {
  const flightDetails = readFileSync(resolve(projectRoot, "app/flight/[id].tsx"), "utf8");
  const joinScreen = readFileSync(resolve(projectRoot, "app/flight/join.tsx"), "utf8");
  const confirmation = readFileSync(resolve(projectRoot, "components/QueueJoinConfirmation.tsx"), "utf8");
  const success = readFileSync(resolve(projectRoot, "components/QueueJoinSuccess.tsx"), "utf8");
  assert.match(flightDetails, /pathname: '\/flight\/join'/);
  assert.doesNotMatch(flightDetails, /pathname: demoJoin\.enabled \? '\/flight\/demo-policy'/);
  assert.match(flightDetails, /Join the Flight/);
  assert.match(flightDetails, /viewerHasLineSkip === true/);
  assert.match(flightDetails, /row\.isViewer && row\.hasLineSkip === true/);
  assert.match(flightDetails, /QUEUE_LINE_SKIPPED/);
  assert.match(flightDetails, /if \(isProductionQueueVerified\(\)\)/);
  assert.doesNotMatch(flightDetails, /pathname: '\/queue\/production-unavailable'/);
  assert.match(joinScreen, /useProductionQueueMutation\(/);
  assert.match(joinScreen, /success=\{queueMutation\.success\}/);
  assert.doesNotMatch(joinScreen, /presentVerifiedQueueJoinSuccess\(flight\.flightId, null\)/);
  assert.match(joinScreen, /useJoinFlightQueueRead\(flight\?\.flightId \?\? 0, flight\?\.flightStatus \?\? null\)/);
  for (const source of [joinScreen, confirmation, success]) {
    assert.doesNotMatch(source, /joinEmptyLegQueue|leaveEmptyLegQueue|skipLine|getMembership|getEmptyLegQueue|createProductionQueueActions|useMutation|fetch\(/);
  }
  assert.match(confirmation, /disabled=\{\(!canSubmitProductionQueueJoin\(\) && !demoEnabled\) \|\| submitting\}/);
  assert.match(confirmation, /if \(decision\.status === 'ready'\)/);
  assert.match(confirmation, /onJoin\?\.\(consent, creditConfirmed\)/);
  assert.doesNotMatch(confirmation, /join-flight-queue-viewer|queueRosterTierLabel/);
  const acknowledgements = readFileSync(resolve(projectRoot, "lib/queueAcknowledgements.ts"), "utf8");
  const acknowledgementScreen = readFileSync(resolve(projectRoot, "components/QueueAcknowledgement.tsx"), "utf8");
  const queueStatus = readFileSync(resolve(projectRoot, "app/flight/queue-status.tsx"), "utf8");
  assert.match(acknowledgements, /Flights may be cancelled or changed due to operational requirements\./);
  assert.match(acknowledgements, /Baggage restrictions apply based on aircraft type and available space\./);
  assert.match(acknowledgements, /Pet policies apply — please confirm your pet meets carrier requirements\./);
  assert.match(acknowledgements, /Are you traveling with a pet\?/);
  assert.match(acknowledgements, /A \$500 pet cleaning fee may apply only if this flight is awarded/);
  assert.match(acknowledgements, /This acknowledgement is not a payment/);
  assert.doesNotMatch(acknowledgements, /DEMO_POLICY|DEMO_PET/);
  assert.match(acknowledgementScreen, /queueAcknowledgementsComplete/);
  assert.match(acknowledgementScreen, /I Acknowledge — Continue/);
  assert.match(acknowledgementScreen, /traveling-pet-\$\{value \? 'yes' : 'no'\}/);
  assert.match(joinScreen, /if \(!acknowledged\)/);
  assert.match(joinScreen, /setAcknowledged\(true\)/);
  assert.match(joinScreen, /productionInternationalJoinStep/);
  assert.match(joinScreen, /pathname: '\/flight\/queue-status'/);
  assert.equal(queueRosterLabel('  AB '), 'AB');
  assert.equal(queueRosterLabel(''), 'Member');
  assert.equal(queueRosterLabel(null), 'Member');
  assert.doesNotMatch(queueStatus, /queueRosterLabel|MemberInitialsAvatar|MemberProfileSheet/);
  assert.doesNotMatch(acknowledgementScreen, /joinEmptyLegQueue|onJoin|fetch\(|payment|useInternationalPassCredit|internationalPassAuthorized|You skipped the line|Use Skip the Line/);
  const international = readFileSync(resolve(projectRoot, "components/ProductionInternationalNotice.tsx"), "utf8");
  const joined = readFileSync(resolve(projectRoot, "components/ProductionQueueJoined.tsx"), "utf8");
  assert.match(international, /International Flight Notice/);
  assert.match(international, /Authorize an International Pass/);
  assert.match(international, /Use an International Pass credit/);
  assert.match(international, /Plus upgrades are not offered from this screen\./);
  assert.match(international, /Neither choice charges a card from this app\./);
  assert.doesNotMatch(international, /\$1,000|fetch\(|skipLine/);
  assert.match(joined, /You're in the queue/);
  assert.match(joined, /View Queue Status/);
  assert.match(joined, /canSubmitProductionQueueJoin/);
  assert.match(joined, /presentJoinedLineSkip/);
  assert.match(joined, /userHasLineSkip: success\.lineSkipApplied/);
  assert.doesNotMatch(joined, /isProductionQueueVerified/);
  assert.match(joined, /lineSkip\.offerPass/);
  assert.match(joined, /onPress=\{onViewStatus\}/);
  assert.match(joined, /production-queue-skip-line/);
  assert.match(joined, /production-queue-line-skipped/);
  assert.match(joined, /production-queue-skip-none/);
  assert.doesNotMatch(joined, /onPress=\{\(\) => undefined\}/);
  assert.doesNotMatch(joined, /skipLine\(|fetch\(/);
  assert.match(queueStatus, /YOUR POSITION/);
  assert.match(queueStatus, /presentQueuePositionRing/);
  assert.doesNotMatch(queueStatus, /join-flight-queue-viewer|queueRosterTierLabel/);
  assert.doesNotMatch(queueStatus, /noteQueuePositionChange/);
  assert.match(queueStatus, /Leave the Queue/);
  assert.match(queueStatus, /presentQueueSkipLineOffer/);
  assert.match(queueStatus, /skipOffer\.kind === 'none' && !mutation\.skipMessage/);
  assert.match(queueStatus, /viewerHasLineSkip === true \|\| viewerRosterRow\?\.hasLineSkip === true/);
  assert.match(queueStatus, /mutationsEnabled: canSubmitProductionQueueJoin\(\)/);
  assert.match(queueStatus, /Use Skip the Line Pass/);
  assert.match(queueStatus, /testID="queue-status-skip-line"/);
  assert.doesNotMatch(queueStatus, /skipLine\(|joinEmptyLegQueue|\/flight\/confirmed|Flight Confirmed|Booking Confirmed/);
  assert.match(queueStatus, /PassCelebration/);
  assert.match(queueStatus, /showSkipCelebration && mutation\.skipMessage/);
  assert.match(queueStatus, /forgetSkipTheLinePasses/);
  assert.match(queueStatus, /readCurrentWinnerCelebration/);
  assert.match(queueStatus, /currentWinner && !showSkipCelebration/);
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: { count: 2 },
    passAlreadyApplied: false,
  }).kind, "ready");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: false,
    mutationsEnabled: true,
    balance: { count: 2 },
    passAlreadyApplied: false,
  }).kind, "hidden");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: "loading",
    passAlreadyApplied: false,
  }).kind, "loading");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: { count: 0 },
    passAlreadyApplied: false,
  }).kind, "none");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: { count: 0 },
    passAlreadyApplied: true,
  }).kind, "already-used");
  assert.deepEqual(presentJoinedLineSkip({
    userHasLineSkip: false,
    balance: { count: 0 },
    mutationsEnabled: true,
  }), { appliedMessage: null, offerPass: false, noneMessage: QUEUE_SKIP_NONE });
  assert.deepEqual(presentJoinedLineSkip({
    userHasLineSkip: true,
    balance: { count: 0 },
    mutationsEnabled: true,
  }), { appliedMessage: QUEUE_LINE_SKIPPED, offerPass: false, noneMessage: null });
  assert.deepEqual(presentJoinedLineSkip({
    userHasLineSkip: false,
    balance: { count: 1 },
    mutationsEnabled: true,
  }).offerPass, true);
  assert.equal(presentJoinedLineSkip({
    userHasLineSkip: null,
    balance: { count: 0 },
    mutationsEnabled: true,
  }).appliedMessage, null);
  assert.equal(presentJoinedLineSkip({
    userHasLineSkip: false,
    balance: "unavailable",
    mutationsEnabled: true,
  }).noneMessage, QUEUE_SKIP_BALANCE_UNAVAILABLE);
  assert.equal(presentJoinedLineSkip({
    userHasLineSkip: false,
    balance: "loading",
    mutationsEnabled: true,
  }).offerPass, false);
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: "unavailable",
    passAlreadyApplied: false,
  }).kind, "unavailable");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: { count: 2 },
    passAlreadyApplied: true,
  }).kind, "already-used");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: true,
    balance: { count: 2 },
    passAlreadyApplied: false,
    viewerIsEffectiveWinner: true,
  }).kind, "ready");
  assert.equal(presentQueueSkipLineOffer({
    inQueue: true,
    mutationsEnabled: false,
    balance: { count: 2 },
    passAlreadyApplied: false,
  }).kind, "closed");
  assert.match(QUEUE_SKIP_NOTE, /updates your place in line/);
  assert.match(QUEUE_SKIP_NOTE, /seat isn’t confirmed yet/);
  assert.match(presentQueueSkipConfirmedMessage(1), /You’re now #1/);
  assert.match(presentQueueSkipConfirmedMessage(1), /seat isn’t confirmed yet/);
  assert.equal(presentQueueSkipFailure({ status: 402, code: "insufficient_credit" }).title, "No passes available");
  assert.equal(presentQueueSkipFailure({ status: 403, code: "ineligible" }).title, "Not eligible");
  assert.equal(presentQueueSkipFailure({ status: 409, code: "closed" }).title, "Queue closed");
  assert.equal(presentQueueSkipFailure({ status: 409, code: "awarded" }).title, "Flight awarded");
  assert.equal(presentQueueSkipFailure({ status: 409, code: "unavailable" }).title, "Pass not applied");
  assert.doesNotMatch(queueStatus, /You are #1|confirmed winner|Flight Secured/);
  assert.match(confirmation, /View My Trips/);
  assert.doesNotMatch(confirmation, /DEMO_PET|simulatedQueue|demo-status-view-trips/);
  const queueRead = readFileSync(resolve(projectRoot, "lib/useJoinFlightQueueRead.ts"), "utf8");
  assert.match(queueRead, /\.read\(requestedFlightId/);
  assert.doesNotMatch(queueRead, /\.join\(|\.leave\(|\.skipLine\(|getMembership|\/api\/membership/);
  assert.match(queueRead, /status === 401/);
  const policy = readFileSync(resolve(projectRoot, "lib/nativeAuthTestPolicy.ts"), "utf8");
  assert.match(policy, /EMPTY_LEG_QUEUE_PATH/);
  assert.match(policy, /method\.toUpperCase\(\) !== 'GET'/);
  assert.match(policy, /'\/api\/membership'/);
  assert.doesNotMatch(policy, /\/api\/membership\//);
  const readiness = readFileSync(resolve(projectRoot, "lib/productionQueueReadiness.ts"), "utf8");
  assert.match(readiness, /deployedMainService: false/);
  const demoRoutes = readFileSync(resolve(projectRoot, "lib/fullAppDemo.ts"), "utf8");
  assert.match(demoRoutes, /policy\|confirmed/);
  assert.doesNotMatch(demoRoutes, /flight\/join/);
  assert.match(confirmation, /label="Join Flight"/);
  assert.match(confirmation, /reviewProductionQueueJoin/);
  assert.match(confirmation, /decision\.status === 'disabled' && demoEnabled/);
  assert.doesNotMatch(confirmation, /internationalPassAuthorized|useInternationalPassCredit/);
});

test("join request bodies, pass consent, conflicts, and account refresh stay behind the closed gate", () => {
  assert.deepEqual(prepareProductionQueueJoinBody("none"), {});
  assert.deepEqual(prepareProductionQueueJoinBody("authorize-pass"), { internationalPassAuthorized: true });
  assert.deepEqual(prepareProductionQueueJoinBody("use-credit"), {
    internationalPassAuthorized: true,
    useInternationalPassCredit: true,
  });
  assert.equal("useInternationalPassCredit" in prepareProductionQueueJoinBody("authorize-pass"), false);
  assert.deepEqual(reviewProductionQueueJoin({
    consent: "authorize-pass",
    internationalPassRequired: true,
  }), { status: "disabled", body: null });
  assert.deepEqual(reviewProductionQueueJoin({
    consent: "none",
    internationalPassRequired: true,
  }), { status: "disabled", body: null });

  const conflict = presentJoinFlightFailure({
    status: 409,
    body: {
      code: "same_day_queue_conflict",
      message: "token secret-value",
      conflict: {
        emptyLegId: 88,
        originAirport: "aus",
        destinationAirport: "TEB",
        departureTime: "2026-11-02T15:00:00.000Z",
        email: "member@example.com",
        token: "secret-value",
      },
    },
  });
  assert.equal(conflict.keepsExistingQueue, true);
  assert.equal(conflict.conflict.emptyLegId, 88);
  assert.equal(conflict.conflict.originAirport, "AUS");
  assert.equal(conflict.conflict.destinationAirport, "TEB");
  assert.equal(JSON.stringify(conflict).includes("secret-value"), false);
  assert.equal(JSON.stringify(conflict).includes("member@example.com"), false);
  assert.match(conflict.body, /existing queue was not changed/);

  assert.equal(presentJoinFlightFailure({ status: 409, code: "queue_closed" }).title, "Queue closed");
  assert.equal(presentJoinFlightFailure({ status: 409, code: "departed" }).title, "Flight departed");
  assert.equal(presentJoinFlightFailure({ status: 409 }).conflict, null);
  assert.match(presentJoinFlightFailure({ status: 400 }).body, /did not accept/);
  assert.match(presentJoinFlightFailure({ status: 401 }).body, /Sign in again/);
  assert.match(presentJoinFlightFailure({ status: 402 }).body, /No card was charged/);
  assert.match(presentJoinFlightFailure({ status: 402 }).body, /choices are still here/);
  const passRequired = presentJoinFlightFailure({ status: 402, code: "international_pass_required" });
  assert.equal(passRequired.code, "international_pass_required");
  assert.match(passRequired.body, /Authorize an International Pass or use an available credit/);
  const missingCredit = presentJoinFlightFailure({ status: 402, code: "insufficient_credit" });
  assert.equal(missingCredit.title, "International Pass credit unavailable");
  assert.match(missingCredit.body, /Authorize an International Pass instead/);
  assert.match(missingCredit.body, /choices are still here/);
  assert.match(presentJoinFlightFailure({ status: 403 }).body, /does not confirm/);
  assert.match(presentJoinFlightFailure({ status: 404 }).body, /no longer available/);
  assert.match(presentJoinFlightFailure({ status: null }).body, /couldn’t reach Bluebird/);

  const closing = "2026-11-01T18:30:00.000Z";
  const params = joinFlightRouteParams(42, {
    ...flight,
    international: true,
    queueClosesAt: closing,
    internationalPassRequired: true,
  });
  assert.equal(params.queueClosesAt, closing);
  assert.equal(params.internationalPassRequired, "1");
  const parsed = parseJoinFlightDisplay(params);
  assert.equal(parsed.queueClosesAt, closing);
  assert.equal(parsed.internationalPassRequired, true);
  assert.match(formatQueueClosingTime(closing), /UTC/);
  assert.equal(formatQueueClosingTime("tomorrow"), null);
  assert.equal(parseJoinFlightDisplay({ flightId: "42", queueClosesAt: "not-a-time" }).queueClosesAt, null);
  assert.equal(parseJoinFlightDisplay({ flightId: "42", internationalPassRequired: "yes" }).internationalPassRequired, null);

  const first = joinFlightRefreshTargets({ environment: "production", clerkUserId: "user_a", flightId: 42 });
  const second = joinFlightRefreshTargets({ environment: "production", clerkUserId: "user_b", flightId: 42 });
  assert.notDeepEqual(first.detail, second.detail);
  assert.notDeepEqual(first.queue, second.queue);
  assert.notDeepEqual(first.myQueues, second.myQueues);
  assert.notDeepEqual(first.profile, second.profile);
  assert.equal(first.detail[2], "user_a");
  assert.equal(first.queue[3], "empty-leg-queue");
  assert.equal(first.profile[3], "profile");
  assert.equal(shouldRefreshAfterJoin({
    gateOpen: canSubmitProductionQueueJoin(),
    requestedUserId: "user_a",
    activeUserId: "user_a",
    signedIn: true,
  }), false);
  assert.equal(shouldRefreshAfterJoin({
    gateOpen: true,
    requestedUserId: "user_a",
    activeUserId: "user_b",
    signedIn: true,
  }), false);
  assert.equal(shouldRefreshAfterJoin({
    gateOpen: true,
    requestedUserId: "user_a",
    activeUserId: null,
    signedIn: false,
  }), false);
});

test("queue acknowledgements and the international step gate the production join", () => {
  assert.equal(queueAcknowledgementsComplete({
    checked: [true, true, false],
    bringingPet: false,
    petFeeAcknowledged: false,
  }), false);
  assert.equal(queueAcknowledgementsComplete({
    checked: [true, true, true],
    bringingPet: null,
    petFeeAcknowledged: false,
  }), false);
  assert.equal(queueAcknowledgementsComplete({
    checked: [true, true, true],
    bringingPet: false,
    petFeeAcknowledged: false,
  }), true);
  assert.equal(queueAcknowledgementsComplete({
    checked: [true, true, true],
    bringingPet: true,
    petFeeAcknowledged: false,
  }), false);
  assert.equal(queueAcknowledgementsComplete({
    checked: [true, true, true],
    bringingPet: true,
    petFeeAcknowledged: true,
  }), true);
  const catalog = [{
    label: "International Empty Legs",
    values: { base: "Extra Fee", plus: true },
  }];
  assert.equal(readInternationalUnlimited(catalog, "plus"), true);
  assert.equal(readInternationalUnlimited(catalog, "base"), false);
  assert.equal(readInternationalUnlimited(catalog, null), null);
  assert.equal(readInternationalUnlimited(catalog, "unknown"), null);
  assert.equal(productionInternationalJoinStep({
    isInternational: false,
    internationalUnlimited: false,
  }), "skip");
  assert.equal(productionInternationalJoinStep({
    isInternational: null,
    internationalUnlimited: false,
  }), "skip");
  assert.equal(productionInternationalJoinStep({
    isInternational: true,
    internationalUnlimited: true,
  }), "not-required");
  assert.equal(productionInternationalJoinStep({
    isInternational: true,
    internationalUnlimited: false,
  }), "required");
  assert.equal(productionInternationalJoinStep({
    isInternational: true,
    internationalUnlimited: null,
    entitlementPending: true,
  }), "pending");
  assert.equal(productionInternationalJoinStep({
    isInternational: true,
    internationalUnlimited: null,
  }), "unknown");
  assert.equal(formatInternationalPassPrice(1000), "$1,000");
  assert.equal(formatInternationalPassPrice(null), null);
  assert.equal(formatInternationalPassPrice(-1), null);
  const priced = joinFlightRouteParams(42, { ...flight, internationalPassPriceUsd: 1000 });
  assert.equal(priced.internationalPassPriceUsd, "1000");
  assert.equal(parseJoinFlightDisplay(priced).internationalPassPriceUsd, 1000);
  assert.equal(parseJoinFlightDisplay({ flightId: "42", internationalPassPriceUsd: "fee" }).internationalPassPriceUsd, null);
  assert.deepEqual(presentAirportCountryRead({
    originCode: "DAL",
    destinationCode: "LHR",
    isPending: true,
    isError: false,
    records: undefined,
  }), { status: "loading", originCountry: null, destinationCountry: null });
  assert.deepEqual(presentAirportCountryRead({
    originCode: "DAL",
    destinationCode: "LHR",
    isPending: false,
    isError: true,
    records: undefined,
  }), { status: "unavailable", originCountry: null, destinationCountry: null });
  assert.deepEqual(presentAirportCountryRead({
    originCode: "DAL",
    destinationCode: "LHR",
    isPending: false,
    isError: false,
    records: [
      { code: "DAL", country: "United States" },
      { code: "LHR", country: "United Kingdom" },
    ],
  }), {
    status: "resolved",
    originCountry: "United States",
    destinationCountry: "United Kingdom",
  });
  assert.equal(presentAirportCountryRead({
    originCode: "DAL",
    destinationCode: "LHR",
    isPending: false,
    isError: false,
    records: [
      { code: "DAL", country: "United States" },
      { code: "LHR", country: null },
    ],
  }).status, "unavailable");
  assert.equal(presentAirportCountryRead({
    originCode: "DAL",
    destinationCode: "LHR",
    isPending: true,
    isError: false,
    records: [
      { code: "DAL", country: "USA" },
      { code: "LHR", country: "United Kingdom" },
    ],
  }).status, "resolved");
  assert.equal(presentAirportCountryRead({
    originCode: null,
    destinationCode: "LHR",
    isPending: true,
    isError: false,
    records: undefined,
  }).status, "unavailable");
  const joinScreen = readFileSync(resolve(projectRoot, "app/flight/join.tsx"), "utf8");
  assert.match(joinScreen, /isInternational: flight\?\.international \?\? null/);
  assert.match(joinScreen, /readPlanInternationalUnlimited/);
  assert.doesNotMatch(joinScreen, /useJoinAirportCountryRead|compareAirportCountries/);
  assert.doesNotMatch(joinScreen, /Bluebird is checking whether you are already in this queue/);
  assert.match(joinScreen, /JoinQueueLoading/);
  const closing = new Date("2099-01-01T00:00:00.000Z").getTime();
  assert.equal(presentQueueCloseCountdown("2099-01-01T01:02:03.000Z", closing), "01:02:03");
  assert.equal(presentQueueCloseCountdown("not-a-time", closing), null);
  assert.equal(presentQueueCloseCountdown(null, closing), null);
});


test("queue actions explain the membership requirement before any request and keep members unchanged", () => {
  // Confirmed non-member or ended membership: blocked before a request, with the plans action.
  assert.equal(queueMembershipGate({ accountIsMember: false }), "membership_required");
  assert.equal(queueMembershipGate({ accountIsMember: false, membershipActive: null }), "membership_required");
  // /api/me can still report the last tier after expiry; the membership record decides.
  assert.equal(queueMembershipGate({ accountIsMember: true, membershipActive: false }), "membership_required");
  // Active members are unchanged.
  assert.equal(queueMembershipGate({ accountIsMember: true, membershipActive: true }), "allowed");
  assert.equal(queueMembershipGate({ accountIsMember: true }), "allowed");
  // Unknown state never blocks: the backend still authorizes the join.
  assert.equal(queueMembershipGate({ accountIsMember: null, membershipActive: null }), "allowed");
  // The backend's membership 403 shows the same notice; other 403s do not.
  for (const code of ["membership_required", "inactive_membership", "not_a_member"]) {
    assert.equal(queueMembershipGate({ accountIsMember: true, membershipActive: true, failure: { status: 403, code } }), "membership_required");
  }
  assert.equal(isMembershipRequiredFailure({ status: 403, code: "profile_incomplete" }), false);
  assert.equal(queueMembershipGate({ accountIsMember: true, failure: { status: 403, code: "profile_incomplete" } }), "allowed");
  assert.equal(QUEUE_MEMBERSHIP_REQUIRED_COPY.action, "View Membership Plans");

  // Membership record states (Production shapes).
  assert.equal(membershipRecordActive({ isMember: true, status: "active" }), true);
  assert.equal(membershipRecordActive({ isMember: false, status: "expired" }), false);
  assert.equal(membershipRecordActive({ isMember: false, status: "canceled" }), false);
  assert.equal(membershipRecordActive({ isMember: false, status: "pending_payment" }), false);
  assert.equal(membershipRecordActive({ isMember: false, status: null }), false);

  // Skip the Line: a membership 403 is explained, other 403s stay "Not eligible".
  const skip = presentQueueSkipFailure({ status: 403, code: "membership_required" });
  assert.equal(skip.title, "Membership required");
  assert.equal(isMembershipRequiredFailure(skip), true);
  assert.equal(presentQueueSkipFailure({ status: 403, code: "ineligible" }).title, "Not eligible");

  // The join screen gates before acknowledgement and offers the plans action.
  const join = readFileSync(resolve(import.meta.dirname, "../app/flight/join.tsx"), "utf8");
  const gate = join.indexOf("queueMembershipGate({");
  assert.ok(gate > 0 && gate < join.indexOf("if (!acknowledged)"), "membership gate runs before the join flow");
  assert.match(join, /onPress: \(\) => router\.push\('\/\(tabs\)\/membership' as never\)/);
  const status = readFileSync(resolve(import.meta.dirname, "../app/flight/queue-status.tsx"), "utf8");
  assert.match(status, /isMembershipRequiredFailure\(mutation\.skipFailure\)[\s\S]{0,300}router\.push\('\/\(tabs\)\/membership' as never\)/);
});
