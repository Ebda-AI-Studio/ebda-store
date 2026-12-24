import { beforeAll, describe, expect, it, vi } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { STORE_PLAN_TO_PLAN_CODE } from '@ebda/shared';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';
import '../src/services/platform/router';
import '../src/lib/store-scope-resolver';
import {
  claimAccountClosing,
  isAccountClosing,
  releaseAccountClosing,
} from '../src/lib/account-closing-fence';
import { insertDoStore, type NewDoStore } from '../src/lib/store-create-do';
import { closeNonCustomerAccount, type ClosureDeps } from '../src/services/account-closure.service';
import { fencedLogin } from '../src/services/account-closure.wiring';

/**
 * Ruling ACCOUNT-CLOSE-2 on workerd with the real platform D1 and the real StoreDO: closing an account and creating a store for it
 * never both succeed, so no store is left without a login. Mutations: drop `NOT_CLOSING_SQL` from the store insert -> "closing
 * wins" and "at the same moment" redden; make the claim unconditional -> "a store wins" and "created between" redden.
 */
const e = env as unknown as { PLATFORM_DB: D1Database; TEST_PLATFORM_MIGRATIONS: unknown[] };

const store = (ownerId: string, slug: string, over: Partial<NewDoStore> = {}): NewDoStore => ({
  name: 'Shop',
  slug,
  ownerId,
  status: 'inactive',
  plan: 'starter',
  settings: { currency: 'EGP' },
  theme: {},
  layoutSettings: {},
  vatRateHundredths: 1400,
  ...over,
});
const owned = async (ownerId: string) =>
  (
    await e.PLATFORM_DB.prepare('SELECT id FROM stores WHERE owner_id = ?1 AND deleted_at IS NULL')
      .bind(ownerId)
      .all<{ id: string }>()
  ).results.map(r => r.id);

/** The closure with the real claim and the real store reads; only the identity service and the ledger bucket are stood in for. */
function closure(over: Partial<ClosureDeps> = {}) {
  const erased = vi.fn();
  const deps: ClosureDeps = {
    env: {
      PDPL_CF_ERASURE_ENABLED: 'true',
      STORE_BACKUPS: { get: async () => null, put: async () => undefined },
    } as never,
    ownedStoreIds: owned,
    liveBilledStoresOf: async () => [],
    describeStores: async ids =>
      ids.map(id => ({ id, name: 'Shop', heldByPlatform: false, deletionRequest: null })),
    claimClosing: claimAccountClosing,
    loginSurfaces: () => [
      fencedLogin({
        name: 'identity',
        exportSubject: async () => ({ surface: 'identity', ndjson: '', records: 0 }),
        eraseSubject: async () => {
          erased();
          return { surface: 'identity', erased: 1, remaining: 0 };
        },
      }),
    ],
    recordRequest: async () => undefined,
    ...over,
  };
  return { deps, erased };
}
const close = (userId: string, deps: ClosureDeps) =>
  closeNonCustomerAccount({ userId, requestId: `close:${userId}` }, deps);

beforeAll(async () => {
  setCfBindings(env as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
  // a new store gets its subscription row in the same batch, and that row names a plan (foreign key). The store's legacy plan is not
  // the plan code: `starter` is the `basic` plan, so the code comes from the same map the insert uses.
  await e.PLATFORM_DB.prepare(
    "INSERT OR IGNORE INTO plans (id, code, name_en, name_ar, limits) VALUES (?1, ?1, 'Plan', 'Plan', '{}')"
  )
    .bind(STORE_PLAN_TO_PLAN_CODE.starter)
    .run();
});

describe('account closing and store creation exclude each other', () => {
  it('a store wins: the claim is refused and leaves no marker', async () => {
    await insertDoStore(store('f-a', 'fence-a'));
    expect(await claimAccountClosing('f-a')).toBe(false);
    expect(await isAccountClosing('f-a')).toBe(false);
  });

  it.each([
    ['without a store limit', null],
    ['with a store limit', 3],
  ])('closing wins: no store can be created afterwards (%s)', async (_n, maxOwnedStores) => {
    const user = `f-b-${maxOwnedStores}`;
    expect(await claimAccountClosing(user)).toBe(true);
    expect(await claimAccountClosing(user)).toBe(true); // repeatable
    await expect(
      insertDoStore(store(user, `fence-b-${maxOwnedStores}`, { maxOwnedStores }))
    ).rejects.toMatchObject({ statusCode: 409, code: 'ACCOUNT_CLOSING' });
    expect(await owned(user)).toEqual([]);
    const subs = await e.PLATFORM_DB.prepare(
      'SELECT COUNT(*) AS n FROM store_subscriptions WHERE store_id NOT IN (SELECT id FROM stores)'
    ).first<{ n: number }>();
    expect(subs!.n).toBe(0);
  });

  it('only that account is fenced, and a re-activated one may open a store again', async () => {
    await claimAccountClosing('f-c');
    await expect(insertDoStore(store('f-other', 'fence-other'))).resolves.toBeTruthy();
    await releaseAccountClosing('f-c');
    await expect(insertDoStore(store('f-c', 'fence-c'))).resolves.toBeTruthy();
  });

  it('at the same moment: exactly one of the two succeeds, every time', async () => {
    for (let i = 0; i < 12; i++) {
      const user = `f-race-${i}`;
      // a creation that fails for any other reason than the fence is not a lost race: it must not count as one
      const create = () =>
        insertDoStore(store(user, `fence-race-${i}`)).then(
          () => 'created',
          (err: { code?: string }) => err.code
        );
      const claim = () => claimAccountClosing(user);
      let made: string | undefined;
      let claimed: boolean;
      if (i % 2) [made, claimed] = await Promise.all([create(), claim()]);
      else [claimed, made] = await Promise.all([claim(), create()]);
      expect(made, `round ${i}`).toBe(claimed ? 'ACCOUNT_CLOSING' : 'created');
      expect(await owned(user), `round ${i}`).toHaveLength(claimed ? 0 : 1);
    }
  });

  it('a store created between "owns no store" and the erasure keeps its login: 409, nothing erased', async () => {
    let reads = 0;
    const { deps, erased } = closure({
      ownedStoreIds: async id => {
        const before = await owned(id);
        if (reads++ === 0) await insertDoStore(store(id, 'fence-gap'));
        return before;
      },
    });
    await expect(close('f-gap', deps)).rejects.toMatchObject({
      statusCode: 409,
      code: 'OWNER_STILL_OWNS_STORES',
    });
    expect(erased).not.toHaveBeenCalled();
    expect(await owned('f-gap')).toHaveLength(1);
  });

  it('the erase step checks again itself: with a store in place the login is not erased, whoever runs it', async () => {
    await insertDoStore(store('f-step', 'fence-step'));
    const { deps, erased } = closure({
      ownedStoreIds: async () => [],
      claimClosing: async () => true,
    });
    await expect(close('f-step', deps)).rejects.toMatchObject({ code: 'CLOSURE_INCOMPLETE' });
    expect(erased).not.toHaveBeenCalled();
  });

  it('an owner without a store closes the account, and a store asked for during the erasure is refused', async () => {
    const during: unknown[] = [];
    const { deps } = closure({
      loginSurfaces: () => [
        fencedLogin({
          name: 'identity',
          exportSubject: async () => ({ surface: 'identity', ndjson: '', records: 0 }),
          eraseSubject: async () => {
            during.push(
              await insertDoStore(store('f-done', 'fence-done')).catch(
                (err: { code?: string }) => err.code
              )
            );
            return { surface: 'identity', erased: 1, remaining: 0 };
          },
        }),
      ],
    });
    expect((await close('f-done', deps)).status).toBe('erased');
    expect(during).toEqual(['ACCOUNT_CLOSING']);
    expect(await owned('f-done')).toEqual([]);
  });
});
