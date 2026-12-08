/**
 * BE:E-1: the identity RPCs on every authenticated request have a 3 s budget (503, never a hang or an allow), concurrent
 * requests share ONE account-state lookup, only a positive answer is cached, and the Store paths that change an account
 * invalidate it (Ruling FP-4).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@api/lib/definer', () => ({ getUserState: async () => null }));
vi.mock('@api/cf/bindings', () => ({
  cfBindings: () => undefined,
  cfWaitUntil: (p: Promise<unknown>) => void p.catch(() => undefined),
}));

const { withIdentityTimeout, IDENTITY_LIVE_TIMEOUT_MS } = await import('@api/lib/identity-timeout');
const { accountStateCached, invalidateAccountState, resetLiveIdentityCache, LIVE_IDENTITY_TTL_MS } =
  await import('@api/lib/identity-live-cache');
const {
  configureIdentityClient,
  setAccountStatus,
  setAccountRole,
  revokeIdentityUser,
  eraseIdentityUser,
  updateIdentityProfile,
} = await import('@api/lib/identity-client');

beforeEach(() => resetLiveIdentityCache());
afterEach(() => {
  vi.useRealTimers();
  configureIdentityClient(undefined);
});

describe('withIdentityTimeout', () => {
  it('passes a fast answer through', async () => {
    await expect(withIdentityTimeout(Promise.resolve(7), 'x')).resolves.toBe(7);
  });

  it('a hanging RPC becomes a 503 IDENTITY_UNAVAILABLE at the budget, not a hang', async () => {
    vi.useFakeTimers();
    const p = withIdentityTimeout(new Promise(() => {}), 'getAccountState');
    const settled = expect(p).rejects.toMatchObject({
      statusCode: 503,
      code: 'IDENTITY_UNAVAILABLE',
    });
    await vi.advanceTimersByTimeAsync(IDENTITY_LIVE_TIMEOUT_MS + 1);
    await settled;
  });

  it('the budget is 3 s', () => {
    expect(IDENTITY_LIVE_TIMEOUT_MS).toBe(3000);
  });
});

describe('accountStateCached', () => {
  const active = { status: 'active' };
  const positive = (v: { status: string } | null) => v?.status === 'active';

  it('6 concurrent requests for one account make ONE lookup (the dashboard burst)', async () => {
    const load = vi.fn(async () => active);
    await Promise.all(Array.from({ length: 6 }, () => accountStateCached('u1', load, positive)));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a positive answer is reused inside the window and re-asked after it', async () => {
    vi.useFakeTimers();
    const load = vi.fn(async () => active);
    await accountStateCached('u1', load, positive);
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LIVE_IDENTITY_TTL_MS + 1);
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a suspended / unknown answer is never cached', async () => {
    const load = vi.fn(async () => ({ status: 'suspended' }));
    await accountStateCached('u1', load, positive);
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(2);
    const none = vi.fn(async () => null);
    await accountStateCached('u2', none, positive);
    await accountStateCached('u2', none, positive);
    expect(none).toHaveBeenCalledTimes(2);
  });

  it('a failed lookup is not cached and does not poison the next one', async () => {
    const load = vi
      .fn<() => Promise<{ status: string }>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(active);
    await expect(accountStateCached('u1', load, positive)).rejects.toThrow('down');
    await expect(accountStateCached('u1', load, positive)).resolves.toBe(active);
  });

  it('accounts do not share an entry', async () => {
    const load = vi.fn(async () => active);
    await accountStateCached('u1', load, positive);
    await accountStateCached('u2', load, positive);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('invalidate drops the entry, and a lookup that was in flight is not stored afterwards', async () => {
    const load = vi.fn(async () => active);
    await accountStateCached('u1', load, positive);
    invalidateAccountState('u1');
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(2);

    const finishers: Array<(v: { status: string }) => void> = [];
    const slow = vi.fn(() => new Promise<{ status: string }>(r => finishers.push(r)));
    const pending = accountStateCached('u3', slow, positive);
    invalidateAccountState('u3'); // suspended while the lookup was running
    finishers[0](active);
    await pending;
    const again = accountStateCached('u3', slow, positive); // must ask again, not serve the pre-suspension answer
    finishers[1](active);
    await again;
    expect(slow).toHaveBeenCalledTimes(2);
  });
});

describe('the Store paths that change an account drop the cache (FP-4)', () => {
  const positive = (v: { status: string } | null) => v?.status === 'active';

  it.each([
    [
      'setAccountStatus',
      (f: ReturnType<typeof fakeRpc>) => setAccountStatus('u1', 'suspended', 'r'),
    ],
    ['setAccountRole', () => setAccountRole('u1', 'staff', 'r')],
    ['updateIdentityProfile', () => updateIdentityProfile('u1', { firstName: 'N' })],
    ['revokeIdentityUser', () => revokeIdentityUser('u1', 'r')],
    ['eraseIdentityUser', () => eraseIdentityUser('u1')],
  ])('%s invalidates, even when the call throws', async (_name, call) => {
    const rpc = fakeRpc();
    configureIdentityClient(rpc);
    const load = vi.fn(async () => ({ status: 'active' }));
    await accountStateCached('u1', load, positive);
    rpc.fail = true;
    await call(rpc).catch(() => undefined);
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

function fakeRpc() {
  const state = { fail: false };
  const maybe = async () => {
    if (state.fail) throw new Error('down');
    return undefined;
  };
  return Object.assign(state, {
    setStatus: maybe,
    setRole: maybe,
    updateProfile: maybe,
    revokeUser: maybe,
    eraseUser: maybe,
  }) as never as {
    fail: boolean;
    setStatus: () => Promise<undefined>;
    setRole: () => Promise<undefined>;
    revokeUser: () => Promise<undefined>;
  };
}

describe('QA-105 diagnostics: which call failed, how long, vs the budget', () => {
  it('a timeout is tagged with the call, elapsed and budget, and reads as timedOut', async () => {
    const { identityFailureFields } = await import('@api/lib/identity-timeout');
    vi.useFakeTimers();
    let caught: unknown;
    const p = withIdentityTimeout(new Promise(() => {}), 'isRevoked').catch(e => (caught = e));
    await vi.advanceTimersByTimeAsync(IDENTITY_LIVE_TIMEOUT_MS + 1);
    await p;
    expect(identityFailureFields(caught)).toMatchObject({
      call: 'isRevoked',
      budgetMs: IDENTITY_LIVE_TIMEOUT_MS,
      timedOut: true,
      errName: 'AppError',
    });
  });

  it('a non-timeout failure is tagged with its call and own error name, not timedOut', async () => {
    const { identityFailureFields } = await import('@api/lib/identity-timeout');
    const boom = Object.assign(new Error('D1_ERROR: no such table'), { name: 'D1Error' });
    const caught = await withIdentityTimeout(Promise.reject(boom), 'getAccountState').catch(e => e);
    expect(identityFailureFields(caught)).toMatchObject({
      call: 'getAccountState',
      errName: 'D1Error',
      timedOut: false,
    });
    expect(identityFailureFields(caught)).not.toHaveProperty('token');
  });
});

describe('a failed sign-in check carries its safe reason (for error tracking only)', () => {
  const secret = 'person@example.invalid sid_0123456789';
  const causeOf = (e: unknown) => (e as Error).cause as Error;

  it('a failed identity call names the call and the error class, never its message', async () => {
    const { getAccountState } = await import('@api/lib/identity-client');
    configureIdentityClient({
      getAccountState: async () => {
        throw Object.assign(new Error(secret), { name: 'D1Error' });
      },
    } as never);
    const e = await getAccountState('u1').catch(x => x);
    expect(e).toMatchObject({ statusCode: 503, code: 'IDENTITY_UNAVAILABLE', details: undefined });
    expect(causeOf(e).name).toBe('IdentityFailure');
    expect(causeOf(e).message).toBe('identity call: getAccountState failed (D1Error)');
  });

  it('the outer step keeps the reason of the inner call and adds the elapsed time', async () => {
    const { identityFailureCause } = await import('@api/lib/identity-timeout');
    const { getAccountState } = await import('@api/lib/identity-client');
    configureIdentityClient({
      getAccountState: async () => {
        throw new TypeError(secret);
      },
    } as never);
    const e = await withIdentityTimeout(getAccountState('u1'), 'getAccountState').catch(x => x);
    expect(identityFailureCause('live check', e).message).toMatch(
      /^live check: getAccountState failed \(TypeError\), \d+ of 3000 ms$/
    );
  });

  it('tells a time limit, an ended request and a missing binding apart', async () => {
    const { identityFailureCause } = await import('@api/lib/identity-timeout');
    vi.useFakeTimers();
    const p = withIdentityTimeout(new Promise(() => {}), 'isRevoked').catch(x => x);
    await vi.advanceTimersByTimeAsync(IDENTITY_LIVE_TIMEOUT_MS + 1);
    expect(identityFailureCause('live check', await p).message).toMatch(
      /^live check: isRevoked timed out \(AppError\), \d+ of 3000 ms$/
    );
    // no call name = not one of this request's own calls, so it came from the shared account-state read
    const ended = new Error(
      'This promise was created by a request that has since ended, so it can never settle.'
    );
    expect(identityFailureCause('live check', ended).message).toBe(
      'live check: unknown request ended (Error)'
    );
    const missing = new Error('ACCOUNTS service binding is not configured');
    expect(identityFailureCause('live check', missing).message).toBe(
      'live check: unknown not configured (Error)'
    );
  });

  it('copies nothing from an unusual error name or message', async () => {
    const { identityFailureCause } = await import('@api/lib/identity-timeout');
    const odd = Object.assign(new Error(secret), { name: secret });
    const cause = identityFailureCause('live check', odd);
    expect(`${cause.name} ${cause.message} ${JSON.stringify(cause)}`).not.toMatch(/person|sid_/);
    expect(cause.cause).toBeUndefined();
    expect(identityFailureCause('live check', undefined).message).toBe(
      'live check: unknown failed (Error)'
    );
  });
});

describe('a cancelled request no longer blocks the next one (shared account read)', () => {
  const positive = (v: { status: string } | null) => v?.status === 'active';
  const active = { status: 'active' };

  it('a read that never ends is replaced: a waiting request reads again itself', async () => {
    vi.useFakeTimers();
    const load = vi
      .fn<() => Promise<{ status: string }>>()
      .mockReturnValueOnce(new Promise(() => {}))
      .mockResolvedValue(active);
    void accountStateCached('u1', load, positive);
    const next = accountStateCached('u1', load, positive);
    await vi.advanceTimersByTimeAsync(IDENTITY_LIVE_TIMEOUT_MS + 1_000);
    const outcome = await Promise.race([next, Promise.resolve().then(() => 'still waiting')]);
    expect(outcome).toBe(active);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a read whose request has ended is read again once; any other failure is passed on', async () => {
    const ended = new Error('This promise was created by a request that has since ended');
    const load = vi
      .fn<() => Promise<{ status: string }>>()
      .mockRejectedValueOnce(ended)
      .mockResolvedValue(active);
    await expect(accountStateCached('u1', load, positive)).resolves.toBe(active);
    const always = vi.fn(async () => Promise.reject(ended));
    await expect(accountStateCached('u2', always, positive)).rejects.toBe(ended);
    expect(always).toHaveBeenCalledTimes(2);
    const down = vi.fn(async () => Promise.reject(new Error('down')));
    await expect(accountStateCached('u3', down, positive)).rejects.toThrow('down');
    expect(down).toHaveBeenCalledTimes(1);
  });

  it('a read that hit the time limit is a refusal for everyone waiting and is not kept', async () => {
    vi.useFakeTimers();
    const slow = vi.fn(() => withIdentityTimeout(new Promise<typeof active>(() => {}), 'x'));
    const waiting = [1, 2].map(() => accountStateCached('u1', slow, positive).catch(e => e));
    await vi.advanceTimersByTimeAsync(IDENTITY_LIVE_TIMEOUT_MS + 1);
    for (const e of await Promise.all(waiting)) expect(e).toMatchObject({ statusCode: 503 });
    expect(slow).toHaveBeenCalledTimes(1);
    const load = vi.fn(async () => active);
    await accountStateCached('u1', load, positive);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
