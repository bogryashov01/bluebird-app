import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEPARTURE_PERIODS,
  departurePeriodForHour,
  formatWaitlistRemaining,
  joinDateAndPeriod,
  presentDeparturePeriod,
  presentWaitlistCountdown,
} from '../scripts/.flight-schedule-presentation.test.mjs';
import { mapProductionFlight } from '../scripts/.flight-schedule-flights.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// Shape of GET /api/empty-legs on 2026-12-08 (ELP → LRU): departure and waitlist close differ.
const elp = mapProductionFlight({
  id: 23524,
  status: 'published',
  originAirport: 'ELP',
  originCity: 'El Paso',
  originTz: 'America/Denver',
  destinationAirport: 'LRU',
  destinationCity: 'Las Cruces',
  destinationTz: 'America/Denver',
  departureTime: '2026-12-10T14:21:00.000Z',
  queueClosesAt: '2026-12-09T21:00:00.000Z',
  durationHours: 0.5,
});

test('Feedback 1: the card countdown reads queueClosesAt, never the departure time', () => {
  const now = Date.parse('2026-12-09T18:25:00.000Z');
  assert.deepEqual(presentWaitlistCountdown(elp.queueClosesAt, now), {
    state: 'open',
    label: 'Waitlist closes in 2h 35m',
    remainingMs: 2 * 3_600_000 + 35 * 60_000,
  });
  // After the waitlist closes the flight still departs later: the card says closed, not departed.
  assert.deepEqual(presentWaitlistCountdown(elp.queueClosesAt, Date.parse('2026-12-09T21:00:00.000Z')), {
    state: 'closed',
    label: 'Waitlist closed',
  });
  assert.equal(presentWaitlistCountdown(elp.queueClosesAt, Date.parse('2026-12-10T09:00:00.000Z')).state, 'closed');
  // The departure date is preserved (origin calendar day), independent of the closing day.
  assert.equal(elp.departureDate, '2026-12-10');
  assert.equal(elp.queueClosesAt.slice(0, 10), '2026-12-09');
});

test('Feedback 1: missing, empty or invalid closing times are unavailable, not guessed', () => {
  const now = Date.parse('2026-12-09T18:25:00.000Z');
  for (const value of [null, undefined, '', '   ', 'not-a-date']) {
    assert.deepEqual(presentWaitlistCountdown(value, now), { state: 'unavailable', label: null }, String(value));
  }
  assert.deepEqual(presentWaitlistCountdown(elp.queueClosesAt, Number.NaN), { state: 'unavailable', label: null });
  const noClose = mapProductionFlight({ id: 1, originAirport: 'ELP', departureTime: '2026-12-10T14:21:00.000Z', queueClosesAt: null });
  assert.equal(presentWaitlistCountdown(noClose.queueClosesAt, now).state, 'unavailable');
});

test('Feedback 1: countdown formatting', () => {
  assert.equal(formatWaitlistRemaining(59_999), 'under 1m');
  assert.equal(formatWaitlistRemaining(60_000), '1m');
  assert.equal(formatWaitlistRemaining(59 * 60_000 + 59_000), '59m');
  assert.equal(formatWaitlistRemaining(3_600_000), '1h 0m');
  assert.equal(formatWaitlistRemaining(2 * 3_600_000 + 35 * 60_000 + 59_000), '2h 35m');
  assert.equal(formatWaitlistRemaining(26 * 3_600_000 + 10 * 60_000), '1d 2h');
});

test('Feedback 1: Discover shows the live countdown and no "GMT" departure clock', () => {
  const discover = read('app/(tabs)/discover/index.tsx');
  assert.match(discover, /const nowMs = useCountdownClock\(\);/);
  assert.match(discover, /presentWaitlistCountdown\(item\.queueClosesAt, nowMs\)/);
  assert.match(discover, /presentWaitlistCountdown\(featured\?\.queueClosesAt, nowMs\)/);
  assert.match(discover, /extraData=\{nowMs\}/, 'the list re-renders as the countdown ticks');
  assert.doesNotMatch(discover, /departureTimeZone/, 'cards no longer print the "GMT-7" zone clock');
  assert.doesNotMatch(discover, /presentWaitlistCountdown\([^)]*departure/i);

  const clock = read('hooks/useCountdownClock.ts');
  assert.match(clock, /AppState\.addEventListener\('change'/, 'refreshes on return to the foreground');
  assert.match(clock, /useFocusEffect/, 'refreshes when the screen regains focus');
  assert.match(clock, /setInterval/);
});

test('Feedback 4: departure periods match the web time slots, inclusive at every boundary', () => {
  assert.deepEqual(DEPARTURE_PERIODS.map((period) => period.label), [
    'Late night', 'Early morning', 'Late morning', 'Afternoon', 'Evening', 'Night',
  ]);
  const expected = {
    0: 'Late night', 4: 'Late night', 5: 'Early morning', 8: 'Early morning', 9: 'Late morning',
    11: 'Late morning', 12: 'Afternoon', 16: 'Afternoon', 17: 'Evening', 19: 'Evening', 20: 'Night', 23: 'Night',
  };
  for (let hour = 0; hour < 24; hour += 1) assert.ok(departurePeriodForHour(hour), `hour ${hour} has a period`);
  for (const [hour, label] of Object.entries(expected)) assert.equal(departurePeriodForHour(Number(hour)), label);
  for (const hour of [-1, 24, 1.5, Number.NaN]) assert.equal(departurePeriodForHour(hour), null);
});

test('Feedback 4: the period uses departureTime in the origin zone, not queueClosesAt or UTC', () => {
  // 14:21Z is 07:21 in Denver (Early morning); in UTC it would be Afternoon.
  assert.equal(presentDeparturePeriod(elp), 'Early morning');
  // The waitlist closes at 21:00Z (14:00 Denver, Afternoon): not used.
  assert.notEqual(presentDeparturePeriod(elp), 'Afternoon');
  assert.equal(joinDateAndPeriod('December 10', presentDeparturePeriod(elp)), 'December 10 · Early morning');

  const evening = mapProductionFlight({ id: 2, originAirport: 'PSP', originTz: 'America/Los_Angeles', departureTime: '2026-12-09T01:15:00.000Z' });
  assert.equal(evening.departureDate, '2026-12-08');
  assert.equal(presentDeparturePeriod(evening), 'Evening');
});

test('Feedback 4: no period is invented when the zone or departure is missing', () => {
  const noZone = mapProductionFlight({ id: 3, originAirport: 'ELP', departureTime: '2026-12-10T14:21:00.000Z' });
  assert.equal(presentDeparturePeriod(noZone), null);
  assert.equal(presentDeparturePeriod({ ...elp, originTz: 'Not/AZone' }), null);
  assert.equal(presentDeparturePeriod({ ...elp, departureInstant: null }), null);
  assert.equal(joinDateAndPeriod('December 10', null), 'December 10');
  assert.equal(joinDateAndPeriod(null, 'Evening'), null);
  // Local sample flights carry an origin-local clock.
  assert.equal(presentDeparturePeriod({ source: 'local', departureInstant: null, originTz: null, departureTime: '18:30' }), 'Evening');
  assert.equal(presentDeparturePeriod({ source: 'local', departureInstant: null, originTz: null, departureTime: null }), null);
});

test('Feedback 4: Flight Details shows "date · period" alongside the departure', () => {
  const details = read('app/flight/[id].tsx');
  assert.match(details, /const departurePeriod = presentDeparturePeriod\(f\);/);
  assert.match(details, /joinDateAndPeriod\(dateLabel, departurePeriod\)/);
  assert.match(details, /testID="flight-detail-schedule"/);
});
