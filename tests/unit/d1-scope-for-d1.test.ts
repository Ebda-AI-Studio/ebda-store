// D1-SCOPE-1 (D09-033): `scopeForD1` is the D1 twin of the Postgres tenant guard; the platform router must call it.
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { runInStoreScope } from '@ebda/database';
import { platformRouter } from '@api/services/platform/router';
import { scopeForD1, TenantScopeViolation } from '../../packages/database/src/tenant-guard';
import { installPlatformD1, uninstallPlatformD1 } from '../helpers/platform-d1-rig';

const S = '11111111-1111-4111-8111-111111111111';
const O = '22222222-2222-4222-8222-222222222222';
const U = '33333333-3333-4333-8333-333333333333';

describe('scopeForD1', () => {
  it('narrows an unfiltered tenant read to the ambient store', () => {
    const r = scopeForD1('StoreSubscription', 'findMany', undefined, { storeId: S });
    expect(r).toEqual({ args: { where: { storeId: S } }, contextless: false });
  });
  it('keeps unique keys at the top level and cannot be widened by OR', () => {
    const r = scopeForD1(
      'StoreFeature',
      'findFirst',
      { where: { id: 'x', OR: [{ storeId: O }] } },
      { storeId: S }
    );
    expect(r.args).toEqual({ where: { id: 'x', OR: [{ storeId: O }], storeId: S } });
  });
  it('refuses another store in where, in a create and in an update', () => {
    const s = { storeId: S };
    expect(() => scopeForD1('StoreFeature', 'findMany', { where: { storeId: O } }, s)).toThrow(
      TenantScopeViolation
    );
    expect(() => scopeForD1('StoreFeature', 'create', { data: { storeId: O } }, s)).toThrow(
      /another store/
    );
    expect(() =>
      scopeForD1('StoreFeature', 'updateMany', { where: {}, data: { storeId: O } }, s)
    ).toThrow(/another store/);
  });
  it('stamps a create that names no store', () => {
    const r = scopeForD1('StoreFeature', 'create', { data: { featureKey: 'k' } }, { storeId: S });
    expect(r.args).toEqual({ data: { featureKey: 'k', storeId: S } });
  });
  it('a user-keyed model needs the ambient user; another user is refused', () => {
    const r = scopeForD1('LegalAcceptance', 'findMany', undefined, { userId: U });
    expect(r.args).toEqual({ where: { userId: U } });
    expect(() =>
      scopeForD1('LegalAcceptance', 'findMany', { where: { userId: O } }, { userId: U })
    ).toThrow(/another user/);
    expect(scopeForD1('PasskeyCredential', 'findMany', undefined, { storeId: S }).contextless).toBe(
      true
    );
  });
  it('global models, hatches and the contextless case are reported, not narrowed', () => {
    expect(scopeForD1('Plan', 'findMany', undefined, { storeId: S })).toEqual({
      args: undefined,
      contextless: false,
    });
    expect(
      scopeForD1('StoreSubscription', 'findMany', undefined, { hatch: 'platform-operator' })
        .contextless
    ).toBe(false);
    expect(scopeForD1('StoreSubscription', 'findMany', undefined, {}).contextless).toBe(true);
  });
  it('an unknown operation on a scoped tenant model fails closed', () => {
    expect(() => scopeForD1('StoreFeature', 'frobnicate', {}, { storeId: S })).toThrow(
      /unknown operation/
    );
  });
});

describe('the platform router sends D1 the narrowed query', () => {
  let d1: DatabaseSync;
  beforeAll(() => {
    d1 = installPlatformD1();
    d1.exec('PRAGMA foreign_keys = OFF'); // only the scoped table matters here
    const insert = d1.prepare(
      'INSERT INTO store_features (id, store_id, feature_key, enabled) VALUES (?, ?, ?, 1)'
    );
    insert.run('feature-own', S, 'whatsapp');
    insert.run('feature-other', O, 'whatsapp');
  });
  afterAll(() => uninstallPlatformD1());

  const dispatch = (method: string, args: unknown) =>
    runInStoreScope(
      S,
      () =>
        platformRouter.route('storeFeature', method, [args], async () => {
          throw new Error('the call did not reach D1');
        }) as Promise<unknown>
    );
  const enabled = (id: string) =>
    (d1.prepare('SELECT enabled FROM store_features WHERE id = ?').get(id) as { enabled: number })
      .enabled;

  it("an unfiltered read never returns another store's row", async () => {
    const rows = (await dispatch('findMany', undefined)) as Array<{ storeId: string }>;
    expect(rows.map(r => r.storeId)).toEqual([S]);
  });

  it("an update that names no store leaves another store's row alone", async () => {
    await dispatch('updateMany', { where: {}, data: { enabled: false } });
    expect(enabled('feature-own')).toBe(0);
    expect(enabled('feature-other')).toBe(1);
  });
});
