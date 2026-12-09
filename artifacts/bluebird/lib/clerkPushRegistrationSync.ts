/**
 * When to POST /me/push-tokens, and with which optional timeZone.
 *
 * Pure policy with an injected `register` call, so it runs under Node tests.
 * The backend is idempotent by Expo token: posting the same token with a new
 * timeZone updates the stored zone, and omitting timeZone keeps it.
 *
 * - Sends once per account, token and zone; repeated launches/foregrounds with
 *   nothing new send nothing more. The record lives in memory only, so the first
 *   sync after every app launch (including the first launch after an update)
 *   posts the token with the current zone.
 * - Records success only after the API answers { registered: true }.
 * - A failure leaves the previous record, so the next trigger retries.
 * - A result that arrives after the account or token changed is discarded.
 * - Compatibility: HTTP 400 for a request that carried timeZone is retried once
 *   without it. `invalid_time_zone` skips that zone until the device zone
 *   changes. Any other 400 is treated as a backend that does not know the field
 *   (the Production API deployed before the timezone release); the app then
 *   registers without timeZone for the rest of this launch. If the retry
 *   without timeZone is rejected too, the 400 was not about the zone and the
 *   field is not disabled.
 */

import type { ClerkPushTokenResult } from './clerkPushRegistration';

export interface PushRegistrationRecord {
  clerkUserId: string;
  token: string;
  /** The zone the server holds from this app run, or null when none was sent. */
  timeZone: string | null;
}

export interface PushRegistrationTarget {
  clerkUserId: string | null;
  token: string | null;
  /** Current device zone; null when detection failed (the field is omitted). */
  timeZone: string | null;
}

export type PushRegistrationOutcome =
  | 'registered'
  | 'unchanged'
  | 'skipped'
  | 'stale'
  | 'failed';

export interface PushRegistrationSyncDeps {
  register: (input: { token: string; timeZone: string | null }) => Promise<ClerkPushTokenResult>;
  /** Re-read after every await: false once the account or token changed. */
  isCurrent: (target: { clerkUserId: string; token: string }) => boolean;
}

export interface PushRegistrationSyncState {
  record: PushRegistrationRecord | null;
  /** Zone the API rejected with invalid_time_zone; not sent again until the device zone changes. */
  rejectedTimeZone: string | null;
  /** The deployed API rejected the optional field; register without it for this launch. */
  timeZoneUnsupported: boolean;
}

export function initialPushRegistrationState(): PushRegistrationSyncState {
  return { record: null, rejectedTimeZone: null, timeZoneUnsupported: false };
}

/** The zone to send, or null to omit the field. */
export function pushTimeZoneToSend(
  state: PushRegistrationSyncState,
  timeZone: string | null,
): string | null {
  if (!timeZone || state.timeZoneUnsupported || timeZone === state.rejectedTimeZone) return null;
  return timeZone;
}

/** True when the server is missing this account, token or (sendable) zone. */
export function needsPushRegistration(
  state: PushRegistrationSyncState,
  target: PushRegistrationTarget,
): boolean {
  if (!target.clerkUserId || !target.token) return false;
  const record = state.record;
  if (!record || record.clerkUserId !== target.clerkUserId || record.token !== target.token) return true;
  const zone = pushTimeZoneToSend(state, target.timeZone);
  return zone !== null && zone !== record.timeZone;
}

export async function syncPushRegistration(
  state: PushRegistrationSyncState,
  target: PushRegistrationTarget,
  deps: PushRegistrationSyncDeps,
): Promise<{ state: PushRegistrationSyncState; outcome: PushRegistrationOutcome }> {
  const { clerkUserId, token } = target;
  if (!clerkUserId || !token) return { state, outcome: 'skipped' };
  if (!needsPushRegistration(state, target)) return { state, outcome: 'unchanged' };

  const owner = { clerkUserId, token };
  let next: PushRegistrationSyncState = {
    ...state,
    // A new device zone gets a fresh chance after an earlier invalid_time_zone.
    rejectedTimeZone: target.timeZone === state.rejectedTimeZone ? state.rejectedTimeZone : null,
  };
  let zone = pushTimeZoneToSend(next, target.timeZone);
  let result = await deps.register({ token, timeZone: zone });
  if (!deps.isCurrent(owner)) return { state, outcome: 'stale' };

  if (result.kind === 'rejected' && result.sentTimeZone && zone !== null) {
    const rejectedZone = zone;
    const invalidZone = result.code === 'invalid_time_zone';
    zone = null;
    result = await deps.register({ token, timeZone: null });
    if (!deps.isCurrent(owner)) return { state, outcome: 'stale' };
    if (invalidZone) {
      next = { ...next, rejectedTimeZone: rejectedZone };
    } else if (result.kind === 'registered') {
      // Accepted without the field, rejected with it: the deployed API predates timeZone.
      next = { ...next, timeZoneUnsupported: true };
    }
  }

  if (result.kind !== 'registered') return { state: next, outcome: 'failed' };
  const previous = state.record;
  const sameRegistration = previous?.clerkUserId === clerkUserId && previous.token === token;
  return {
    state: {
      ...next,
      record: {
        clerkUserId,
        token,
        // Omitting the field keeps the server's earlier zone for the same token.
        timeZone: zone ?? (sameRegistration ? previous.timeZone : null),
      },
    },
    outcome: 'registered',
  };
}
