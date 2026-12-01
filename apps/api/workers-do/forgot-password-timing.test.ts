// DO customer-auth forgot-password timing (register FOUND: found vs unknown shoppers answered after different amounts of work).
// `CustomerAuthFlows.requestReset` used to await the DO op (a token INSERT + trim for a FOUND account, nothing for an unknown one)
// before returning, so response time told an attacker which addresses have an account. The whole request now runs after the answer
// (cfWaitUntil): here the DO op is held shut behind a gate and the answer must still arrive at once, identical for found and
// unknown; opening the gate afterwards must still issue exactly one link, send one mail and run the audit hook for the FOUND one.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, runWithWaitUntil, type CfBindings } from '../src/cf/bindings';

const mails = vi.hoisted(() => ({ reset: [] as Array<{ storeId: string; path: string }> }));
vi.mock('../src/services/email.service', () => ({
  EmailService: {
    sendPasswordReset: async (storeId: string, d: { resetPath: string }) => {
      mails.reset.push({ storeId, path: d.resetPath });
    },
  },
}));

import { CustomerAuthClient, mintScopedToken } from '../src/lib/customer-auth';
import { CustomerAuthFlows } from '../src/services/customer-auth-flows';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stub = (s: string) => e.STORE_DO.get(e.STORE_DO.idFromName(s));
const HOUR = 3_600_000;

/** A client whose every DO op waits for `gate`: a slow token path. */
class GatedClient extends CustomerAuthClient {
  constructor(
    storeId: string,
    readonly gate: Promise<void>
  ) {
    super(storeId);
  }
  override async call<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    await this.gate;
    return super.call<T>(op, args);
  }
}

const resetRows = (storeId: string) =>
  runInDurableObject(
    stub(storeId),
    (d: StoreDO) =>
      (d as unknown as { ctx: DurableObjectState }).ctx.storage.sql
        .exec(`SELECT COUNT(*) AS n FROM _cauth_tokens WHERE type = 'password_reset'`)
        .one().n as number
  );

async function register(storeId: string, email: string, id: string) {
  const t = mintScopedToken(storeId);
  await new CustomerAuthClient(storeId).call('register', {
    id,
    email,
    passwordHash: TEST_PASSWORD_HASH,
    firstName: 'A',
    lastName: 'B',
    verification: { tokenHash: t.hash, expiresAt: Date.now() + 24 * HOUR, rowId: `v-${id}` },
  });
}

/** Run requestReset like a request: collect what it hands to waitUntil, report whether the answer arrived within 250 ms. */
async function ask(storeId: string, email: string, gate: Promise<void>, audited: string[]) {
  const detached: Array<Promise<unknown>> = [];
  const answer = await Promise.race([
    runWithWaitUntil(
      p => detached.push(p),
      () =>
        CustomerAuthFlows.requestReset(new GatedClient(storeId, gate), email, f => {
          audited.push(f.userId);
        })
    ),
    new Promise<'TOO_SLOW'>(r => setTimeout(() => r('TOO_SLOW'), 250)),
  ]);
  return { answer, detached };
}

beforeAll(() => {
  setCfBindings(e as unknown as CfBindings);
});

describe('DO forgot-password: the answer does not wait for the token path', () => {
  it('a slow token path still answers null at once for a found AND an unknown address, with no DO work awaited', async () => {
    const S = 'fpt-slow';
    await register(S, 'known@x.test', 'u-fpt-slow');
    let open!: () => void;
    const gate = new Promise<void>(r => (open = r));
    const audited: string[] = [];

    const found = await ask(S, 'known@x.test', gate, audited);
    const unknown = await ask(S, 'nobody@x.test', gate, audited);

    // identical answer, nothing awaited, nothing written yet
    expect(found.answer).toBeNull();
    expect(unknown.answer).toBeNull();
    expect(await resetRows(S)).toBe(0);
    expect(mails.reset).toHaveLength(0);

    // the work still happens, after the answer
    open();
    await Promise.all([...found.detached, ...unknown.detached]);
    expect(await resetRows(S)).toBe(1);
    expect(mails.reset.filter(m => m.storeId === S)).toHaveLength(1);
    expect(mails.reset.find(m => m.storeId === S)!.path).toMatch(
      /^\/auth\/reset-password\?token=fpt-slow~[0-9a-f]{64}$/
    );
    expect(audited).toEqual(['u-fpt-slow']);
  });

  it('a failing DO op is swallowed (logged), never surfaced to the answer', async () => {
    const S = 'fpt-fail';
    const failing = new Promise<void>((_, rej) => setTimeout(() => rej(new Error('do down')), 10));
    failing.catch(() => undefined);
    const audited: string[] = [];
    const r = await ask(S, 'known@x.test', failing, audited);
    expect(r.answer).toBeNull();
    await Promise.all(r.detached);
    expect(audited).toEqual([]);
  });
});
