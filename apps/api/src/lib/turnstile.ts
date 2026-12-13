/**
 * Cloudflare Turnstile on the public merchant signup form (fake-store hardening).
 *
 * OFF BY DEFAULT. With `TURNSTILE_SECRET_KEY` unset every call returns `off` and no network request is made, so the
 * deployment behaves exactly as it did before the site key and secret exist. Set both (`TURNSTILE_SECRET_KEY` here,
 * `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in the admin app) and the gate turns on with no code change.
 *
 * Verdicts:
 *   off         - no secret configured: nothing to check (the caller lets the request through unchanged).
 *   ok          - Cloudflare accepted the token.
 *   refused     - no token, or Cloudflare rejected it: the caller answers 400 and creates nothing.
 *   unavailable - the verify endpoint could not be reached, timed out, or answered non-JSON. FAIL OPEN, deliberately:
 *                 a Cloudflare blip must not close merchant signup (the same posture the signup rate limiters take on a
 *                 Redis error). The other signup controls - honeypot, form token, disposable-domain block, the IP and
 *                 subnet budgets - still apply, so this is one layer lost, not the whole gate.
 *
 * The token is single-use and expires after 300 s; Cloudflare checks the sitekey/secret pair and, when `remoteip` is
 * sent, that the solve came from the same address.
 */
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;

export type TurnstileVerdict = 'off' | 'ok' | 'refused' | 'unavailable';

export function turnstileSecret(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.TURNSTILE_SECRET_KEY ?? '').trim();
  return raw === '' ? null : raw;
}

/** True when the control is configured (both keys must exist; the server only needs the secret to enforce). */
export function turnstileEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return turnstileSecret(env) !== null;
}

export async function verifyTurnstile(
  token: unknown,
  opts: {
    ip?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {}
): Promise<TurnstileVerdict> {
  const secret = turnstileSecret(opts.env);
  if (!secret) return 'off';
  // A missing token while the control is ON is a refusal, not a pass: the widget is what mints it.
  if (typeof token !== 'string' || token.trim() === '') return 'refused';

  const fetchImpl = opts.fetchImpl ?? fetch;
  const body = new URLSearchParams({ secret, response: token.trim() });
  if (opts.ip) body.set('remoteip', opts.ip);

  try {
    const res = await fetchImpl(VERIFY_URL, {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
    });
    if (!res.ok) return 'unavailable';
    const data = (await res.json()) as { success?: unknown };
    return data.success === true ? 'ok' : 'refused';
  } catch {
    return 'unavailable';
  }
}
