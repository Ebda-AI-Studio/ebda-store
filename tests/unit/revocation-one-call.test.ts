/**
 * COST-LIMITS-1216 (a): the two revocation reads of one authenticated request (is this jti denied, what is the user's token
 * version) are ONE AuthState call for a current token, and revocation stays EXACT: nothing is memoised, a denial or a version
 * bump is seen by the very next read. The Durable Object here is the real command engine over node:sqlite, one database per shard.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CfRedis } from '@api/cf/ioredis-cf';
import { AuthStateStore, type Op } from '@api/cf/auth-state-core';
import { shardKey, shardOf } from '@api/cf/auth-state-client';
import { clearCfBindings, setCfBindings, type CfBindings } from '@api/cf/bindings';
import { createSqlite } from '../helpers/sqlite-sql';

vi.mock('@api/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

class FakeAuthStateNamespace {
  readonly stores = new Map<string, AuthStateStore>();
  readonly calls: Array<{ shard: string; ops: Op[] }> = [];
  idFromName(name: string) {
    return name;
  }
  get(id: unknown) {
    const name = String(id);
    if (!this.stores.has(name)) this.stores.set(name, new AuthStateStore(createSqlite()));
    const store = this.stores.get(name)!;
    return {
      apply: async (ops: Op[]) => {
        this.calls.push({ shard: name, ops });
        return ops.map(op => store.run(op, Date.now()));
      },
    } as never;
  }
}

const UID = '11111111-1111-4111-8111-111111111111';
const UUID = '22222222-2222-4222-8222-222222222222';
const NEW_JTI = `${UID}.${UUID}`; // a current access token: <userId>.<uuid>
const OLD_JTI = UUID; // a token minted before this change

let ns: FakeAuthStateNamespace;
let redis: CfRedis;
let service: {
  jtiDeniedAndTokenVersion(
    j: string | undefined,
    u: string
  ): Promise<{ denied: boolean; tv: number | null }>;
};

beforeEach(() => {
  ns = new FakeAuthStateNamespace();
  setCfBindings({ AUTH_STATE: ns, KV_CACHE: {} } as unknown as CfBindings);
  redis = new CfRedis();
});
afterEach(() => clearCfBindings());

describe('shard co-location of a current token', () => {
  it('the jti denylist key of `<userId>.<uuid>` lives on the shard of the user token version', () => {
    expect(shardOf(`jti:deny:${NEW_JTI}`)).toBe(shardOf(`user:tv:${UID}`));
    expect(shardKey(`jti:deny:${NEW_JTI}`)).toBe(`user:tv:${UID}`);
  });
  it('a plain-uuid jti (minted before) keeps hashing on its own key, so an old denial is still found', () => {
    expect(shardKey(`jti:deny:${OLD_JTI}`)).toBe(`jti:deny:${OLD_JTI}`);
    expect(shardOf(`jti:deny:${OLD_JTI}`)).not.toBeNaN();
  });
  it('other keys are untouched', () => {
    expect(shardKey('lockout:x:attempts')).toBe('lockout:x');
    expect(shardKey(`user:tv:${UID}`)).toBe(`user:tv:${UID}`);
  });
});

/** the two revocation reads exactly as `authenticate` starts them: together, in one Promise.all */
const revocationReads = (jti: string) =>
  Promise.all([redis.exists(`jti:deny:${jti}`), redis.get(`user:tv:${UID}`)]);

describe('the two revocation reads of one request', () => {
  it('a current token: ONE AuthState call answers both, nothing denied, version read', async () => {
    await redis.set(`user:tv:${UID}`, '3');
    ns.calls.length = 0;
    const [denied, tv] = await revocationReads(NEW_JTI);
    expect([denied, tv]).toEqual([0, '3']);
    expect(ns.calls).toHaveLength(1);
  });

  it('a denial is seen by the very next read (exact, no memo), and a version bump too', async () => {
    await redis.set(`user:tv:${UID}`, '3');
    expect((await revocationReads(NEW_JTI))[0]).toBe(0);
    await redis.setex(`jti:deny:${NEW_JTI}`, 60, '1'); // logout
    expect((await revocationReads(NEW_JTI))[0]).toBe(1);
    await redis.set(`user:tv:${UID}`, '4'); // revoke all sessions
    expect((await revocationReads(NEW_JTI))[1]).toBe('4');
  });

  it('an OLD token (plain uuid jti): both reads still answer correctly (two shards, two calls, one wave)', async () => {
    await redis.set(`user:tv:${UID}`, '2');
    await redis.setex(`jti:deny:${OLD_JTI}`, 60, '1');
    ns.calls.length = 0;
    expect(await revocationReads(OLD_JTI)).toEqual([1, '2']);
    expect(ns.calls).toHaveLength(2);
  });

  it('a cache miss is a null version (the caller then reads the database)', async () => {
    expect(await revocationReads(NEW_JTI)).toEqual([0, null]);
  });

  it('reads of one microtask and one shard fold, WRITES never do', async () => {
    ns.calls.length = 0;
    await Promise.all([
      redis.set(`user:tv:${UID}`, '1'),
      redis.setex(`jti:deny:${NEW_JTI}`, 60, '1'),
    ]);
    expect(ns.calls).toHaveLength(2);
  });

  it('a failed AuthState read fails every read of the batch (never "not denied")', async () => {
    ns.get = () =>
      ({
        apply: async () => {
          throw new Error('do down');
        },
      }) as never;
    await expect(revocationReads(NEW_JTI)).rejects.toThrow('do down');
  });
});

// OLD-JTI-COMPAT-1216: a token minted before the `<userId>.<uuid>` jti (a plain-uuid jti) is still honoured: it hashes on its own
// key and its denial is found there. The longest lifetime of such a token is the impersonation token's 1 h or JWT_EXPIRES_IN
// (default 30 min); an operator override would have to exceed 30 days to outlive this date. After it, no valid access token has a
// plain jti, so the "OLD token" cases above and the plain-jti paragraph of docs/plans/2026-12-16-do-calls.md are deleted (the
// shard rule itself stays: it is how the current format co-locates).
describe('old-jti compatibility has an end date', () => {
  it('fails after 2027-01-16 so the plain-jti cases are removed, not kept for ever', () => {
    expect(
      Date.now() < Date.UTC(2027, 0, 16),
      'OLD-JTI-COMPAT-1216 has expired: delete the plain-uuid jti cases in this file, in latency-budget.test.ts and the compat note in docs/plans/2026-12-16-do-calls.md'
    ).toBe(true);
  });
});
