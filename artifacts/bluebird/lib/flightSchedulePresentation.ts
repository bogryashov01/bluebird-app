/**
 * Departure period and waitlist countdown for flight cards and Flight Details.
 *
 * Two different timestamps come from GET /api/empty-legs and must never be mixed:
 *  - `departureTime` (+ `originTz`): when the flight leaves. Members see it as a
 *    date and an approximate period of the day ("Dec 10 · Late morning").
 *  - `queueClosesAt`: when the waitlist (queue) closes. Members see it only as a
 *    live countdown ("Waitlist closes in 2h 35m").
 */

/**
 * Departure periods, matching the Bluebird web app's time slots: the hour of
 * `departureTime` in the origin airport's time zone, bucketed inclusively.
 */
export const DEPARTURE_PERIODS = [
  { startHour: 0, endHour: 4, label: 'Late night' },
  { startHour: 5, endHour: 8, label: 'Early morning' },
  { startHour: 9, endHour: 11, label: 'Late morning' },
  { startHour: 12, endHour: 16, label: 'Afternoon' },
  { startHour: 17, endHour: 19, label: 'Evening' },
  { startHour: 20, endHour: 23, label: 'Night' },
] as const;

export type DeparturePeriod = (typeof DEPARTURE_PERIODS)[number]['label'];

export function departurePeriodForHour(hour: number): DeparturePeriod | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  return DEPARTURE_PERIODS.find((period) => hour >= period.startHour && hour <= period.endHour)?.label ?? null;
}

function hourInTimeZone(instant: string, timeZone: string): number | null {
  const ms = Date.parse(instant);
  if (!Number.isFinite(ms)) return null;
  try {
    const hourPart = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms)).find((part) => part.type === 'hour')?.value;
    const hour = Number(hourPart);
    return Number.isInteger(hour) ? hour % 24 : null;
  } catch {
    // An unknown zone is not replaced with UTC or the device zone: the period would be invented.
    return null;
  }
}

export interface DeparturePeriodInput {
  source: 'production' | 'local';
  departureInstant: string | null;
  originTz: string | null;
  /** Local sample flights only: the origin-local "HH:mm" clock. */
  departureTime: string | null;
}

/**
 * The approximate departure period, or null when the API did not provide both
 * the departure instant and the origin time zone. Never uses `queueClosesAt`.
 */
export function presentDeparturePeriod(flight: DeparturePeriodInput): DeparturePeriod | null {
  if (flight.source === 'local') {
    const match = /^([01]?\d|2[0-3]):[0-5]\d$/.exec(flight.departureTime ?? '');
    return match ? departurePeriodForHour(Number(match[1])) : null;
  }
  const zone = flight.originTz?.trim();
  if (!flight.departureInstant || !zone) return null;
  const hour = hourInTimeZone(flight.departureInstant, zone);
  return hour === null ? null : departurePeriodForHour(hour);
}

/** "December 10 · Late morning"; the date alone when the period is unknown. */
export function joinDateAndPeriod(dateLabel: string | null, period: DeparturePeriod | null): string | null {
  if (!dateLabel) return null;
  return period ? `${dateLabel} · ${period}` : dateLabel;
}

export type WaitlistCountdown =
  | { state: 'open'; label: string; remainingMs: number }
  | { state: 'closed'; label: string }
  | { state: 'unavailable'; label: null };

/** "2d 4h", "2h 35m", "35m", "under 1m". */
export function formatWaitlistRemaining(remainingMs: number): string {
  const totalMinutes = Math.floor(remainingMs / 60_000);
  if (totalMinutes < 1) return 'under 1m';
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/**
 * Countdown to the server's `queueClosesAt`. A missing or invalid timestamp is
 * "unavailable" and is never replaced with the departure time.
 */
export function presentWaitlistCountdown(queueClosesAt: string | null | undefined, nowMs: number): WaitlistCountdown {
  if (typeof queueClosesAt !== 'string' || !queueClosesAt.trim() || !Number.isFinite(nowMs)) {
    return { state: 'unavailable', label: null };
  }
  const closingMs = Date.parse(queueClosesAt);
  if (!Number.isFinite(closingMs)) return { state: 'unavailable', label: null };
  const remainingMs = closingMs - nowMs;
  if (remainingMs <= 0) return { state: 'closed', label: 'Waitlist closed' };
  return { state: 'open', label: `Waitlist closes in ${formatWaitlistRemaining(remainingMs)}`, remainingMs };
}

/** Countdowns show minutes, so a 15-second tick keeps them current without per-second renders. */
export const WAITLIST_COUNTDOWN_TICK_MS = 15_000;
