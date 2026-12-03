import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  presentAircraft,
  presentAircraftLabel,
  presentAircraftName,
} from '../scripts/.aircraft-presentation.test.mjs';
import { discoverFlightMatchesQuery } from '../scripts/.aircraft-presentation-discover.test.mjs';
import { joinFlightRouteParams, parseJoinFlightDisplay } from '../scripts/.aircraft-presentation-join.test.mjs';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

// Shape returned today by GET /api/empty-legs/:id for this aircraft.
const learjet = { aircraftType: null, aircraftTypeName: 'Learjet 60', aircraftTypeCode: 'LJ60' };

test('Learjet 60 is shown as Midsize with the type code hidden', () => {
  assert.deepEqual(presentAircraft(learjet), { name: 'Midsize', code: null });
  assert.deepEqual(presentAircraft({ aircraftTypeName: '  LEARJET   60 ' }), { name: 'Midsize', code: null });
  assert.deepEqual(presentAircraft({ aircraftType: 'Learjet-60' }), { name: 'Midsize', code: null });
  assert.equal(presentAircraftName(learjet), 'Midsize');
  assert.equal(presentAircraftLabel('Learjet 60'), 'Midsize');
});

test('LJ60 alone identifies the aircraft', () => {
  assert.deepEqual(presentAircraft({ aircraftTypeName: null, aircraftType: null, aircraftTypeCode: 'LJ60' }), { name: 'Midsize', code: null });
  assert.deepEqual(presentAircraft({ aircraftTypeCode: 'lj-60' }), { name: 'Midsize', code: null });
  assert.equal(presentAircraftLabel('LJ60'), 'Midsize');
  // A raw-looking name with the LJ60 code still hides both.
  assert.deepEqual(presentAircraft({ aircraftTypeName: 'Lear 60', aircraftTypeCode: 'LJ60' }), { name: 'Midsize', code: null });
});

test('the helper is idempotent', () => {
  assert.equal(presentAircraftLabel(presentAircraftLabel('Learjet 60')), 'Midsize');
  assert.deepEqual(presentAircraft({ aircraftTypeName: 'Midsize' }), { name: 'Midsize', code: null });
});

test('other aircraft models and categories are unchanged', () => {
  for (const [name, code] of [
    ['Learjet 45', 'LJ45'],
    ['Learjet 60XR', 'LJ6X'],
    ['Learjet 75', 'LJ75'],
    ['Phenom 300', 'E55P'],
    ['Citation XLS', 'C56X'],
    ['Challenger 350', 'CL35'],
    ['King Air 350', 'B350'],
    ['Light Jet', null],
  ]) {
    assert.deepEqual(presentAircraft({ aircraftTypeName: name, aircraftTypeCode: code }), { name, code }, name);
    assert.equal(presentAircraftLabel(name), name);
  }
  assert.equal(presentAircraftLabel('LJ600'), 'LJ600');
  assert.equal(presentAircraftLabel('Learjet 600'), 'Learjet 600');
  // Name falls back to aircraftType exactly as before.
  assert.deepEqual(presentAircraft({ aircraftTypeName: '  ', aircraftType: 'Phenom 300' }), { name: 'Phenom 300', code: null });
});

test('missing aircraft data stays missing', () => {
  assert.deepEqual(presentAircraft(null), { name: null, code: null });
  assert.deepEqual(presentAircraft(undefined), { name: null, code: null });
  assert.deepEqual(presentAircraft({}), { name: null, code: null });
  assert.deepEqual(presentAircraft({ aircraftTypeName: null, aircraftType: '', aircraftTypeCode: ' ' }), { name: null, code: null });
  assert.equal(presentAircraftLabel(null), '');
  assert.equal(presentAircraftLabel(undefined), '');
  assert.equal(presentAircraftLabel(''), '');
});

test('the API object is not modified', () => {
  const flight = { ...learjet };
  presentAircraft(flight);
  assert.deepEqual(flight, learjet);
});

test('Discover search matches the displayed name, not the hidden model', () => {
  const flight = { fromAirport: 'TEB', toAirport: 'PBI', fromCity: 'Teterboro', toCity: 'West Palm Beach', aircraftType: 'Learjet 60', departureDate: null, duration: null };
  assert.equal(discoverFlightMatchesQuery(flight, 'midsize'), true);
  assert.equal(discoverFlightMatchesQuery(flight, 'learjet'), false);
  assert.equal(discoverFlightMatchesQuery({ ...flight, aircraftType: 'Phenom 300' }, 'phenom'), true);
});

test('queue join screens show Midsize while route params keep the API value', () => {
  const params = joinFlightRouteParams(23444, {
    fromAirport: 'TEB', toAirport: 'PBI', fromCity: 'Teterboro', toCity: 'West Palm Beach',
    departureDate: '2026-12-10', departureTime: '09:00',
    aircraftType: null, aircraftTypeName: 'Learjet 60',
    international: false, status: 'published', queueClosesAt: null,
  });
  assert.equal(params.aircraft, 'Learjet 60');
  assert.equal(parseJoinFlightDisplay(params).aircraft, 'Midsize');
  assert.equal(parseJoinFlightDisplay({ ...params, aircraft: 'Phenom 300' }).aircraft, 'Phenom 300');
  assert.equal(parseJoinFlightDisplay({ ...params, aircraft: '' }).aircraft, null);
});

test('every customer-facing aircraft display uses the helper; images keep the raw value', () => {
  const discover = read('app/(tabs)/discover/index.tsx');
  assert.match(discover, /const featuredAircraftDisplay = presentAircraft\(featured\);/);
  assert.match(discover, /featuredAircraftDisplay\.code,/);
  assert.match(discover, /presentAircraftLabel\(item\.aircraftType\), formatDateTime\(item\)/);
  assert.match(discover, /: aircraftImage\(item\.aircraftType\)/);

  const details = read('app/flight/[id].tsx');
  assert.match(details, /const aircraftDisplay = presentAircraft\(f\);/);
  assert.match(details, /detail: aircraftDisplay\.code \?\? undefined,/);
  assert.doesNotMatch(details, /f\.aircraftTypeCode\?\.trim\(\)/);

  const trips = read('app/(tabs)/trips/index.tsx');
  assert.match(trips, /presentAircraftLabel\(flight\.aircraftType\), fmtDate/);
  assert.match(trips, /source=\{aircraftImage\(flight\.aircraftType\)\}/);

  assert.match(read('components/ClerkTrips.tsx'), /presentAircraftName\(flight\) \|\| presentAircraftLabel\(leg\.aircraftType\)/);
  assert.match(read('app/trip/[id]/index.tsx'), /presentAircraftLabel\(flight\.aircraftType\) \|\| 'Aircraft unavailable'/);
  assert.match(read('app/flight/checklist.tsx'), /presentAircraftLabel\(trip\.leg\.aircraftType\)/);
  assert.match(read('app/flight/confirmed.tsx'), /presentAircraftLabel\(params\.aircraftType\)/);
  assert.match(read('app/queue/joined.tsx'), /presentAircraftLabel\(params\.aircraftType\)/);
  assert.match(read('lib/addToCalendar.ts'), /\[cityRoute, presentAircraftLabel\(info\.aircraftType\),/);
  assert.match(read('components/QueueJoinSuccess.tsx'), /presentAircraftLabel\(flight\.aircraft\)/);
  assert.match(read('components/QueueJoinConfirmation.tsx'), /presentAircraftLabel\(flight\.aircraft\)/);
  assert.match(read('components/WinnerFlightNotice.tsx'), /presentAircraftLabel\(aircraft\)/);
  assert.match(read('components/FlightCard.tsx'), /presentAircraftLabel\(flight\.aircraftType\)/);
  assert.match(read('components/FullAppDemoViews.tsx'), /presentAircraft\(flight\)\.name \|\| presentAircraft\(flight\)\.code/);

  // Only the helper knows the alias.
  for (const file of ['app/(tabs)/discover/index.tsx', 'app/flight/[id].tsx', 'app/(tabs)/trips/index.tsx', 'components/ClerkTrips.tsx', 'lib/addToCalendar.ts']) {
    assert.doesNotMatch(read(file), /Learjet|LJ60|'Midsize'/, file);
  }
});
