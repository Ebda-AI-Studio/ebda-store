import {
  browserSupportsWebAuthn,
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser';
import { AccountsError, accountsFetch, type AccessGrant } from './accounts';

/**
 * Browser half of passkeys for the admin app (server half: apps/accounts/src/passkeys.ts, the shared identity service).
 * The ceremony host is the page's own origin, which is exactly what the identity service reads from `Origin`.
 */

export type PasskeyMode = 'modal' | 'conditional';

export const passkeysSupported = (): boolean =>
  typeof window !== 'undefined' && browserSupportsWebAuthn();

export const passkeyAutofillSupported = async (): Promise<boolean> =>
  passkeysSupported() && (await browserSupportsWebAuthnAutofill());

/** The person dismissed the prompt, picked nothing, or a newer ceremony replaced this one. */
export function isPasskeyCancel(e: unknown): boolean {
  const name = (e as { name?: string } | null)?.name;
  return name === 'NotAllowedError' || name === 'AbortError';
}

/**
 * Sign-in ceremony against the identity service: begin -> browser prompt -> finish. Resolves to a Store access token.
 * The browser sends this page's own origin, which is what the identity service derives the WebAuthn RP ID from (so existing
 * passkeys registered for this host keep working). Rejects with the browser's own error when the prompt is cancelled (see
 * isPasskeyCancel) or with `Error(code)` when the service refuses.
 *
 * `finish` gets the last step, the one that makes the session, and runs it in its turn: the prompt itself may stay open for long.
 */
export async function passkeyAssertion<T>(
  mode: PasskeyMode,
  finish: (verify: (signal: AbortSignal) => Promise<AccessGrant>) => Promise<T>
): Promise<T> {
  let options: PublicKeyCredentialRequestOptionsJSON;
  try {
    options = await accountsFetch<PublicKeyCredentialRequestOptionsJSON>('/passkey/login/options', {
      method: 'POST',
      json: {},
    });
  } catch {
    throw new Error('PASSKEY_BEGIN_FAILED');
  }

  const response: AuthenticationResponseJSON = await startAuthentication({
    optionsJSON: options,
    useBrowserAutofill: mode === 'conditional',
  });

  return finish(async signal => {
    try {
      return await accountsFetch<AccessGrant>('/passkey/login/verify', {
        json: { response, aud: 'store' },
        signal,
      });
    } catch (e) {
      throw new Error(e instanceof AccountsError ? e.code : 'PASSKEY_AUTH_FAILED');
    }
  });
}

/** Run the browser half of a registration ceremony for options the API already issued. */
export const passkeyRegistration = (optionsJSON: PublicKeyCredentialCreationOptionsJSON) =>
  startRegistration({ optionsJSON });

/**
 * Step-up ceremony (Plan 2026-12-01-step-up-scope-and-passkey): the SIGNED-IN user re-confirms with a passkey. The identity service
 * issues a challenge bound to that user (single use, 2 minutes), the browser asks for user verification, and the service answers
 * with a fresh session grant (a fresh `auth_time`). `bearer` is the current account token. Rejects with the browser's own error
 * when the prompt is cancelled (see isPasskeyCancel) or `Error(code)` when the service refuses.
 */
export async function passkeyStepUpAssertion<T>(
  bearer: string,
  finish: (verify: (signal: AbortSignal) => Promise<AccessGrant>) => Promise<T>
): Promise<T> {
  let options: PublicKeyCredentialRequestOptionsJSON;
  try {
    options = await accountsFetch<PublicKeyCredentialRequestOptionsJSON>(
      '/passkey/step-up/options',
      { method: 'POST', json: {}, bearer }
    );
  } catch (e) {
    throw new Error(e instanceof AccountsError ? e.code : 'PASSKEY_BEGIN_FAILED');
  }
  const response: AuthenticationResponseJSON = await startAuthentication({ optionsJSON: options });
  return finish(async signal => {
    try {
      return await accountsFetch<AccessGrant>('/passkey/step-up/verify', {
        json: { response, aud: 'store' },
        bearer,
        signal,
      });
    } catch (e) {
      throw new Error(e instanceof AccountsError ? e.code : 'PASSKEY_AUTH_FAILED');
    }
  });
}

/** True when the account has a passkey registered for THIS host (one registered for another host is never offered by the browser). */
export async function hasPasskeyHere(bearer: string): Promise<boolean> {
  const list = await accountsFetch<{ passkeys: Array<{ rp_id: string }> }>('/passkeys', { bearer });
  return list.passkeys.some(p => p.rp_id === window.location.hostname);
}
