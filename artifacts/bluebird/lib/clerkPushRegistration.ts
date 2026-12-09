/**
 * Clerk push-token registration for POST and DELETE /me/push-tokens.
 *
 * The body is the Expo token and, for registration, the optional IANA
 * `timeZone` (omitted when unknown; never null, empty, or a guessed zone).
 * Clerk identifies the member. A failed or
 * missing endpoint returns unavailable and never throws to sign-in, messaging,
 * or navigation. Tokens and session JWTs are not written to logs.
 */

import {
  ProductionAuthCancelledError,
  ProductionAuthHttpError,
  ProductionAuthInvalidJsonError,
  ProductionAuthNetworkError,
  ProductionAuthRequestError,
  ProductionAuthSchemaError,
  ProductionAuthTimeoutError,
  PRODUCTION_AUTH_TIMEOUT_MS,
} from './productionAuthApi';
import { requestProductionJson } from './productionRequestTransport';
import {
  validateMainBluebirdApiBaseUrl,
  type MainBluebirdApiEnvironment,
} from './mainBluebirdApiConfig';
import { isNativeProductionAuthTestEnabled } from './nativeAuthTestPolicy';
import {
  acceptPushTimeZone,
  acceptRetrievedPushToken,
  CLERK_PUSH_TOKEN_PATH,
} from './clerkPushNotifications';

export type ClerkPushTokenResult =
  | { kind: 'disabled' }
  | { kind: 'registered' }
  | { kind: 'revoked' }
  | { kind: 'invalid-token' }
  /** HTTP 400. `code` is the server's error code (e.g. invalid_time_zone) when it sent one. */
  | { kind: 'rejected'; code: string | null; sentTimeZone: boolean }
  | { kind: 'unavailable' };

export interface ClerkPushTokenRequest {
  enabled: boolean;
  nativeAuthTest?: boolean;
  environment: MainBluebirdApiEnvironment;
  baseUrl: string;
  token: string;
  /** Registration only. Sent when it is a valid IANA zone; otherwise omitted. */
  timeZone?: string | null;
  getAccessToken: () => Promise<string | null>;
  fetcher?: typeof fetch;
}

const ERROR_CODE = /^[a-z][a-z0-9_]{0,63}$/;

async function readErrorCode(response: Response): Promise<string | null> {
  try {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const code = (payload as { code?: unknown }).code;
    return typeof code === 'string' && ERROR_CODE.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function parsePushTokenAck(value: unknown, field: 'registered' | 'revoked'): true {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('push-token');
  }
  if ((value as Record<string, unknown>)[field] !== true) throw new Error('push-token');
  return true;
}

async function submitClerkPushToken(
  input: ClerkPushTokenRequest,
  action: 'register' | 'revoke',
): Promise<ClerkPushTokenResult> {
  const nativeAuthTest = input.nativeAuthTest ?? isNativeProductionAuthTestEnabled();
  if (input.enabled !== true || nativeAuthTest) return { kind: 'disabled' };
  const accepted = acceptRetrievedPushToken(input.token);
  if (!accepted) return { kind: 'invalid-token' };
  let baseUrl: string;
  try {
    baseUrl = validateMainBluebirdApiBaseUrl(input.baseUrl, input.environment);
  } catch {
    return { kind: 'unavailable' };
  }
  const field = action === 'register' ? 'registered' : 'revoked';
  const timeZone = action === 'register' ? acceptPushTimeZone(input.timeZone) : null;
  const body: { token: string; timeZone?: string } = { token: accepted };
  if (timeZone) body.timeZone = timeZone;
  try {
    await requestProductionJson({
      url: `${baseUrl}${CLERK_PUSH_TOKEN_PATH}`,
      fetcher: input.fetcher ?? fetch,
      method: action === 'register' ? 'POST' : 'DELETE',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      credentials: 'omit',
      timeoutMs: PRODUCTION_AUTH_TIMEOUT_MS,
      prepareHeaders: async () => {
        let accessToken: string | null;
        try {
          accessToken = await input.getAccessToken();
        } catch {
          throw new ProductionAuthRequestError('Main API access token is unavailable.', 'token');
        }
        if (typeof accessToken !== 'string' || accessToken.trim() === '' || /\s/.test(accessToken)) {
          throw new ProductionAuthRequestError('Main API access token is unavailable.', 'token');
        }
        return { Authorization: `Bearer ${accessToken}` };
      },
      parse: (value) => parsePushTokenAck(value, field),
      errors: {
        timeout: (duration) => new ProductionAuthTimeoutError(duration),
        cancelled: () => new ProductionAuthCancelledError(),
        network: () => new ProductionAuthNetworkError(),
        http: async (response) => new ProductionAuthHttpError(
          response.status,
          response.status === 400 ? { code: await readErrorCode(response), body: null } : null,
        ),
        invalidJson: () => new ProductionAuthInvalidJsonError(),
        schema: () => new ProductionAuthSchemaError('push-token'),
      },
    });
    return { kind: field };
  } catch (error) {
    if (error instanceof ProductionAuthHttpError && error.status === 400) {
      return { kind: 'rejected', code: error.serverCode, sentTimeZone: timeZone !== null };
    }
    return { kind: 'unavailable' };
  }
}

export function registerClerkPushToken(input: ClerkPushTokenRequest): Promise<ClerkPushTokenResult> {
  return submitClerkPushToken(input, 'register');
}

export function revokeClerkPushToken(input: ClerkPushTokenRequest): Promise<ClerkPushTokenResult> {
  return submitClerkPushToken(input, 'revoke');
}
