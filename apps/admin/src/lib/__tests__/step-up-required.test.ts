// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ERROR_AR, ERROR_EN, resolveErrorMessage } from '../error-messages';

/**
 * TEN-4 + Ruling STEP-UP-KEEP-SESSION-1. The API answers 403 STEP_UP_REQUIRED when the sign-in is older than 30 min. The admin
 * asks the person to confirm in place and retries the original request ONCE. It never ends the session: no call to the
 * identity service's /logout, no navigation. (This file replaces the old contract "sign out, then redirect to /login".)
 */
const stale = {
  success: false,
  error: { code: 'STEP_UP_REQUIRED', message: 'Sign in again to confirm this change' },
};

interface Call {
  url: string;
  method: string;
}
let calls: Call[];
let queue: Array<{ status: number; body: unknown }>;
const assign = vi.fn();

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET' });
      const next = queue.shift() ?? { status: 200, body: { success: true, data: { ok: true } } };
      return { ok: next.status < 400, status: next.status, json: async () => next.body };
    })
  );
}

async function load() {
  vi.resetModules();
  const api = await import('../api');
  const stepUp = await import('../step-up');
  return { ...api, ...stepUp };
}

beforeEach(() => {
  calls = [];
  queue = [];
  assign.mockReset();
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { pathname: '/stores/s1/staff', search: '?tab=1', assign },
  });
  stubFetch();
});
afterEach(() => vi.unstubAllGlobals());

const noLogout = () => {
  expect(calls.filter(c => /\/logout|\/revoke/.test(c.url))).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
};

describe('STEP_UP_REQUIRED handling', () => {
  it('shows the prompt and makes NO logout/revoke call and no navigation', async () => {
    const { apiPost, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(settle => {
      opened += 1;
      settle('cancelled');
    });
    queue.push({ status: 403, body: stale });
    await apiPost('/stores/s1/staff', { email: 'a@b.co' });
    expect(opened).toBe(1);
    noLogout();
  });

  it('cancel: the original error comes back, nothing is retried, the session is untouched', async () => {
    const { apiPost, registerStepUpHost } = await load();
    registerStepUpHost(settle => settle('cancelled'));
    queue.push({ status: 403, body: stale });
    const res = await apiPost('/stores/s1/staff', { email: 'a@b.co' });
    expect(res.error?.code).toBe('STEP_UP_REQUIRED');
    expect(res.error?.message).toBe(ERROR_EN.STEP_UP_REQUIRED);
    expect(calls).toHaveLength(1); // no retry, no refresh, nothing else
    noLogout();
  });

  it('with no dialog mounted it fails closed the same way (no retry, no logout)', async () => {
    const { apiPost } = await load();
    queue.push({ status: 403, body: stale });
    const res = await apiPost('/stores/s1/staff', {});
    expect(res.error?.code).toBe('STEP_UP_REQUIRED');
    expect(calls).toHaveLength(1);
    noLogout();
  });

  it('success: the ORIGINAL request is retried exactly once and its answer is returned', async () => {
    const { apiPost, registerStepUpHost } = await load();
    registerStepUpHost(settle => settle('confirmed'));
    queue.push(
      { status: 403, body: stale },
      { status: 200, body: { success: true, data: { id: 'inv1' } } }
    );
    const res = await apiPost('/stores/s1/staff', { email: 'a@b.co' });
    expect(res).toEqual({ data: { id: 'inv1' }, error: null });
    const posts = calls.filter(c => c.method === 'POST' && c.url.endsWith('/stores/s1/staff'));
    expect(posts).toHaveLength(2);
    noLogout();
  });

  it('a retry that is refused again is NOT retried a second time', async () => {
    const { apiPost, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(settle => {
      opened += 1;
      settle('confirmed');
    });
    queue.push({ status: 403, body: stale }, { status: 403, body: stale });
    const res = await apiPost('/stores/s1/staff', {});
    expect(res.error?.code).toBe('STEP_UP_REQUIRED');
    expect(calls).toHaveLength(2);
    expect(opened).toBe(1);
  });

  it('two simultaneous STEP_UP_REQUIRED responses show ONE prompt; both requests retry once', async () => {
    const { apiPost, registerStepUpHost } = await load();
    let opened = 0;
    let settle!: (o: 'confirmed' | 'cancelled') => void;
    registerStepUpHost(s => {
      opened += 1;
      settle = s;
    });
    queue.push({ status: 403, body: stale }, { status: 403, body: stale });
    const a = apiPost('/stores/s1/staff', { n: 1 });
    const b = apiPost('/stores/s1/staff', { n: 2 });
    await vi.waitFor(() => expect(opened).toBe(1));
    await new Promise(r => setTimeout(r, 10));
    expect(opened).toBe(1);
    settle('confirmed');
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.error).toBeNull();
    expect(rb.error).toBeNull();
    expect(calls).toHaveLength(4); // 2 refused + 2 retried, one each
    noLogout();
  });

  it('a body that cannot be re-sent (a file upload) is not retried: a clear "press again" note, form state kept', async () => {
    const { apiRequest, registerStepUpHost } = await load();
    registerStepUpHost(settle => settle('confirmed'));
    queue.push({ status: 403, body: stale });
    const res = await apiRequest('/stores/s1/upload', { method: 'POST', body: new FormData() });
    expect(res.error?.code).toBe('STEP_UP_CONFIRMED_RETRY');
    expect(res.error?.message).toBe(ERROR_EN.STEP_UP_CONFIRMED_RETRY);
    expect(calls).toHaveLength(1);
    noLogout();
  });

  it('a 401 TOKEN_REVOKED keeps its behaviour (session ended -> sign-in page), never the step-up prompt', async () => {
    const { apiGet, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(() => void (opened += 1));
    queue.push(
      { status: 401, body: { success: false, error: { code: 'TOKEN_REVOKED', message: 'x' } } },
      { status: 401, body: { success: false, error: { code: 'NO_SESSION', message: 'x' } } }
    );
    const res = await apiGet('/stores/s1/orders');
    expect(res.error?.code).toBe('TOKEN_REVOKED');
    expect(opened).toBe(0);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(String(assign.mock.calls[0][0])).toMatch(/^\/login\?returnTo=.*&ended=1$/);
  });

  it('has an Egyptian-Arabic and an English message for both codes', () => {
    for (const code of ['STEP_UP_REQUIRED', 'STEP_UP_CONFIRMED_RETRY']) {
      expect(ERROR_AR[code]).toMatch(/[؀-ۿ]/);
      expect(ERROR_EN[code]).toMatch(/^[A-Za-z]/);
    }
    expect(
      resolveErrorMessage({
        code: 'STEP_UP_REQUIRED',
        status: 403,
        serverMessage: 'x',
        locale: 'ar',
      })
    ).toBe(ERROR_AR.STEP_UP_REQUIRED);
  });

  it('the sources never pair the step-up path with a logout', () => {
    const root = path.resolve(__dirname, '../..');
    const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
    for (const f of [
      'lib/step-up.ts',
      'lib/step-up-reauth.ts',
      'components/auth/StepUpDialog.tsx',
    ]) {
      expect(read(f)).not.toMatch(/accountsLogout|performLogout|\/logout|revoke\(/);
    }
    expect(read('lib/session-ended.ts')).not.toMatch(/handleStepUpRequired/);
    expect(read('lib/api.ts')).not.toMatch(/handleStepUpRequired/);
    for (const l of ['en', 'ar']) {
      const j = JSON.parse(read(`i18n/messages/${l}.json`));
      expect(typeof j.auth.stepUp.title).toBe('string');
      expect(typeof j.auth.login.stepUpRequired).toBe('string');
    }
  });
});

const jwtFor = (claims: Record<string, unknown>) =>
  `h.${btoa(JSON.stringify(claims)).replace(/=/g, '')}.s`;

describe('review follow-ups (impersonation, refresh subject, backstop)', () => {
  it('a "view as" session never gets the prompt: unavailable message, original session untouched, one request', async () => {
    const { apiPost, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(() => void (opened += 1));
    localStorage.setItem('accessToken', jwtFor({ sub: 'merchant', impersonatedBy: 'support-1' }));
    queue.push({ status: 403, body: stale });
    const res = await apiPost('/stores/s1/staff', {});
    expect(res.error?.code).toBe('IMPERSONATION_FORBIDDEN');
    expect(res.error?.message).toBe(ERROR_EN.IMPERSONATION_FORBIDDEN);
    expect(opened).toBe(0);
    expect(calls).toHaveLength(1);
    noLogout();
  });

  it('a refresh whose identity cookie now belongs to ANOTHER account never re-establishes the Store session', async () => {
    const { rememberGrant, refreshAccessToken, clearStoredSession } = await load();
    rememberGrant({ access_token: jwtFor({ sub: 'A' }), expires_at: Date.now() + 900_000 });
    queue.push({
      status: 200,
      body: {
        success: true,
        data: { access_token: jwtFor({ sub: 'B' }), expires_at: Date.now() + 900_000 },
      },
    });
    expect(await refreshAccessToken()).toBeNull();
    expect(calls.filter(c => /\/auth\/session/.test(c.url))).toEqual([]);
    expect(String(assign.mock.calls[0]?.[0])).toMatch(/^\/login\?.*ended=1$/);
    clearStoredSession();
  });

  it('a refresh for the SAME account still establishes the Store session', async () => {
    const { rememberGrant, refreshAccessToken, clearStoredSession } = await load();
    rememberGrant({ access_token: jwtFor({ sub: 'A' }), expires_at: Date.now() + 900_000 });
    queue.push(
      {
        status: 200,
        body: {
          success: true,
          data: { access_token: jwtFor({ sub: 'A' }), expires_at: Date.now() + 900_000 },
        },
      },
      { status: 200, body: { success: true, data: { user: { id: 'A' } } } }
    );
    expect(await refreshAccessToken()).not.toBeNull();
    expect(calls.filter(c => /\/auth\/session/.test(c.url))).toHaveLength(1);
    clearStoredSession();
  });

  it('a prompt nobody answers settles as cancelled after the backstop, so the next step-up is not stuck', async () => {
    vi.useFakeTimers();
    try {
      const { requestStepUp, registerStepUpHost, STEP_UP_PROMPT_TIMEOUT_MS } = await load();
      registerStepUpHost(() => undefined); // an invisible dialog that never answers
      const first = requestStepUp();
      await vi.advanceTimersByTimeAsync(STEP_UP_PROMPT_TIMEOUT_MS + 1);
      await expect(first).resolves.toBe('cancelled');
      const second = requestStepUp(Date.now() + 1);
      await vi.advanceTimersByTimeAsync(STEP_UP_PROMPT_TIMEOUT_MS + 1);
      await expect(second).resolves.toBe('cancelled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('with no host registered it settles cancelled at once', async () => {
    const { requestStepUp } = await load();
    await expect(requestStepUp()).resolves.toBe('cancelled');
  });
});

describe('MFA_ENROLLMENT_REQUIRED (AUTH-PASSKEY-1)', () => {
  it('has an Arabic and an English message', () => {
    expect(ERROR_AR.MFA_ENROLLMENT_REQUIRED).toMatch(/[؀-ۿ]/);
    expect(ERROR_EN.MFA_ENROLLMENT_REQUIRED).toMatch(/^[A-Za-z]/);
  });
});
