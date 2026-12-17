/**
 * COST-LIMITS-1216, cross-version revocation: a denial WRITTEN by one release must be FOUND by the release before it.
 *
 * Why: a rollback (cf-api-deploy.yml rolls back by itself when the live check fails) or a rollout (isolates of two versions run side
 * by side) puts the PREVIOUS release's code in front of denials the NEXT release wrote. The key string `jti:deny:<jti>` is the same
 * in both; what must also be the same is the key-to-SHARD mapping, or the old code looks on another AuthState shard, misses the
 * denial and accepts a signed-out token. The within-version tests (revocation-one-call) cannot see this.
 *
 * Releases:
 *   R0 = main before this work (FROZEN below: never edit it)
 *   R1 = the READER release (#1515): the new shard rule, still mints plain-uuid jtis (FROZEN below)
 *   R2 = the WRITER release (this branch): mints `<userId>.<uuid>`; its shard rule is R1's
 * The rule that makes this safe: a release may only MINT a jti format whose shard the previous release already computes the same
 * way. R1 minted plain uuids (same shard under R0). R2 mints `<userId>.<uuid>` (R1 already reads it from the token-version shard).
 *
 * This file lives in both PRs. In release 1 it checks R1-vs-R0; here it checks R2-vs-R1 and keeps the R0 hazard as documentation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { CfRedis } from '@api/cf/ioredis-cf';
import { AuthStateStore, type Op } from '@api/cf/auth-state-core';
import { fnv1a, AUTH_STATE_SHARDS, shardOf } from '@api/cf/auth-state-client';
import { clearCfBindings, setCfBindings, type CfBindings } from '@api/cf/bindings';
import { signAccessToken } from '@api/services/session-tokens';
import { createSqlite } from '../helpers/sqlite-sql';

vi.mock('@api/lib/logger', () => ({
  default: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ---- FROZEN fixtures: the shard rules of R0 (main before COST-LIMITS-1216) and R1 (#1515), copied verbatim. Do not edit. ---------
const PUBLIC_RL_KEY = /^rl:(?:public|public-tenant|store-miss|public-search):(.+)$/;
function r0ShardKey(key: string): string {
  const rl = PUBLIC_RL_KEY.exec(key);
  if (rl) return `rl-client:${rl[1]}`;
  return key.replace(/:(attempts|locked|row)$/, '');
}
const R1_JTI_DENY_KEY = /^jti:deny:([^.:/\s]{1,64})\.[0-9a-f-]{36}$/;
function r1ShardKey(key: string): string {
  const rl = PUBLIC_RL_KEY.exec(key);
  if (rl) return `rl-client:${rl[1]}`;
  const jti = R1_JTI_DENY_KEY.exec(key);
  if (jti) return `user:tv:${jti[1]}`;
  return key.replace(/:(attempts|locked|row)$/, '');
}
const r0Shard = (key: string): number => fnv1a(r0ShardKey(key)) % AUTH_STATE_SHARDS;
const r1Shard = (key: string): number => fnv1a(r1ShardKey(key)) % AUTH_STATE_SHARDS;
// -------------------------------------------------------------------------------------------------------------------------------

class RecordingNamespace {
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
let ns: RecordingNamespace;
let redis: CfRedis;
beforeEach(() => {
  ns = new RecordingNamespace();
  setCfBindings({ AUTH_STATE: ns, KV_CACHE: {} } as unknown as CfBindings);
  redis = new CfRedis();
});
afterEach(() => clearCfBindings());

/** the jti of an access token exactly as this release mints it */
const mintedJti = (): string =>
  (
    jwt.decode(signAccessToken({ userId: UID, email: 'a@b.c', role: 'customer' } as never)) as {
      jti: string;
    }
  ).jti;

describe('release 2 (writer) vs release 1 (reader): what R2 mints must hash where R1 looks', () => {
  it('a denial of a jti minted by THIS release is written on the shard the R1 rule reads', async () => {
    // 24 tokens: a wrong shard rule would coincide by chance (1 in 32) for one token, never for all of them
    for (let i = 0; i < 24; i++) {
      const key = `jti:deny:${mintedJti()}`;
      ns.calls.length = 0;
      await redis.setex(key, 60, '1'); // the real writer of this release (logout / impersonation end)
      expect(ns.calls).toHaveLength(1);
      expect(ns.calls[0]!.shard).toBe(`shard-${r1Shard(key)}`); // R1 would look here
      expect(shardOf(key)).toBe(r1Shard(key));
      expect(await redis.exists(key)).toBe(1);
    }
  });

  it('the access-token and impersonation mint sites sign `<userId>.<uuid>` (refresh, MFA challenge and invite tokens are not access tokens and keep plain uuids; not scanned here)', () => {
    expect(mintedJti()).toMatch(new RegExp(`^${UID}\\.[0-9a-f-]{36}$`));
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../apps/api/src/routes/admin.routes.ts'),
      'utf8'
    );
    const exprs = [...src.matchAll(/jwtid:\s*([^,\n]+)/g)].map(m => m[1]!.trim());
    expect(exprs.length).toBeGreaterThan(0);
    for (const e of exprs)
      expect(e, `jwtid expression: ${e}`).toBe('`${target.id}.${crypto.randomUUID()}`');
  });

  it('R2 still finds a denial of a plain-uuid jti written by R1 (a token minted before this release)', async () => {
    const key = 'jti:deny:22222222-2222-4222-8222-222222222222';
    expect(shardOf(key)).toBe(r1Shard(key));
    await redis.setex(key, 60, '1');
    expect(ns.calls[0]!.shard).toBe(`shard-${r1Shard(key)}`);
    expect(await redis.exists(key)).toBe(1);
  });
});

describe('the hazard that makes release 2 wait for release 1', () => {
  it('a `<userId>.<uuid>` denial is NOT on the shard R0 (main, before release 1) reads', () => {
    const key = `jti:deny:${UID}.22222222-2222-4222-8222-222222222222`;
    expect(shardOf(key)).toBe(r1Shard(key));
    expect(shardOf(key)).not.toBe(r0Shard(key)); // a rollback past release 1 would lose this denial
  });
});
