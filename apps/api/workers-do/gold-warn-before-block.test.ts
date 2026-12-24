import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, applyD1Migrations, runInDurableObject } from 'cloudflare:test';
import { decodeRpc, encodeRpc } from '@ebda-src/repo';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

// Register row 751 item 2: a manual gold rate (gold pricing on, automatic rate off) is WARNED about before the 26 h block, not only
// after it. Real workerd: the real StoreDO (SQLite), the D1 directory, the real GoldRateService / watch selection / watch handler.
// Only the platform edges are faked: the identity service (owner e-mail), the e-mail transport, the alert sink and the sentinel store.
const h = vi.hoisted(() => ({
  owners: new Map<string, string>(),
  sentinels: new Set<string>(),
  emails: [] as Array<{ storeId: string; kind: string; to: string }>,
  alerts: [] as Array<{ level: string; scope?: string; source?: string }>,
}));
vi.mock('../src/lib/identity-client', async orig => ({
  ...(await orig<typeof import('../src/lib/identity-client')>()),
  getAccountState: async (id: string) =>
    h.owners.has(id)
      ? { id, email: h.owners.get(id), firstName: 'T', lastName: 'T' }
      : { id, email: '', firstName: 'T', lastName: 'T' },
}));
vi.mock('../src/services/redis.service', () => ({
  redis: {
    getClient: () => ({
      get: async (k: string) => (h.sentinels.has(k) ? '1' : null),
      set: async (k: string) => {
        h.sentinels.add(k);
        return 'OK';
      },
      del: async (k: string) => (h.sentinels.delete(k) ? 1 : 0),
    }),
  },
}));
vi.mock('../src/services/email.service', () => ({
  EmailService: {
    sendGoldRateNotice: async (storeId: string, kind: string, d: { to: string }) => {
      h.emails.push({ storeId, kind, to: d.to });
    },
  },
}));
vi.mock('../src/services/alerts.service', () => ({
  sendAlert: async (o: { level: string; scope?: string; source?: string }) => {
    h.alerts.push(o);
    return {};
  },
}));

const { GoldRateService } = await import('../src/services/gold-rate/gold-rate.service');
const { enableAutomaticRate } = await import('../src/services/gold-rate/automatic');
const { goldRateWatchFor } = await import('../src/lib/jobs/gold-stores');
const { handleGoldRateStalenessWatch } =
  await import('../src/lib/inngest/functions/gold-rate-staleness-watch');

const e = env as unknown as {
  PLATFORM_DB: D1Database;
  TEST_PLATFORM_MIGRATIONS: unknown[];
  STORE_DO: DurableObjectNamespace<StoreDO>;
};
const stubFor = (name: string) => e.STORE_DO.get(e.STORE_DO.idFromName(name));
type Answer = { ok: true; json: string } | { ok: false; code: string; status: number };
const op = async (stub: ReturnType<typeof stubFor>, store: string, name: string, args: object) =>
  (await stub.moneyOp(store, name, encodeRpc(args))) as Answer;
const val = (a: Answer) => {
  if (!a.ok) throw new Error(`refused ${a.code}`);
  return decodeRpc<any>(a.json);
};

const MIN = 60_000;
const T0 = 1_700_000_000_000;
const step = { run: async <T>(_id: string, fn: () => Promise<T>) => fn() };
const watchTick = (storeId: string, now: Date) =>
  handleGoldRateStalenessWatch({ step, event: { data: { alarm: true, storeId } } }, now);

/** Backdate every karat's applied rate to `minutes` (+ 30 s, so the floor lands exactly on `minutes`) before `now`. */
async function ageRatesTo(storeId: string, minutes: number, now = Date.now()) {
  await runInDurableObject(stubFor(storeId), (_i, s) => {
    s.storage.sql.exec(
      'UPDATE gold_rates_current SET applied_at = ?',
      now - minutes * MIN - 30_000
    );
  });
}

/** A DO store registered in the D1 directory, gold pricing set to (enabled, feedEnabled), one rate applied; optionally one gold product. */
async function seed(
  id: string,
  o: { enabled: boolean; feedEnabled: boolean; owner: string | null; product?: boolean }
) {
  await e.PLATFORM_DB.prepare(
    "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'do', 'active', ?5, ?5)"
  )
    .bind(id, `Shop ${id}`, `slug-${id}`, `owner-${id}`, T0)
    .run();
  if (o.owner) h.owners.set(`owner-${id}`, o.owner);
  const stub = stubFor(id);
  await stub.seed({
    products: [],
    store: {
      id,
      slug: `slug-${id}`,
      name: `Shop ${id}`,
      currency: 'EGP',
      ownerId: `owner-${id}`,
      createdAt: T0,
      updatedAt: T0,
    },
  });
  await runInDurableObject(stub, (_i, s) => {
    if (!o.product) return;
    // a gold-priced row is the repricer's: the guard trigger needs do_flags.gold_reprice (as restoreFrom does); the rate below prices it
    s.storage.sql.exec(
      `INSERT INTO do_flags (name, value) VALUES ('gold_reprice', 1) ON CONFLICT (name) DO UPDATE SET value = 1`
    );
    s.storage.sql.exec(
      `INSERT INTO products (id, store_id, name, slug, price, inventory, status, pricing_mode, gold_karat, gold_weight_mg, making_charge_type, making_charge_value, gold_margin_bps)
       VALUES ('gp1', ?, 'Ring', 'ring', 1000, 10, 'active', 'gold_rate', 21, 3250, 'per_gram', 15000, 0)`,
      id
    );
    s.storage.sql.exec(`UPDATE do_flags SET value = 0 WHERE name = 'gold_reprice'`);
  });
  val(
    await op(stub, id, 'goldUpdateSettings', {
      input: {
        enabled: o.enabled,
        feedEnabled: o.feedEnabled,
        feedPremiumBps: 0,
        maxAgeMinutes: 1560,
        jumpConfirmBps: 500,
        roundingStep: 100,
        showBreakdown: false,
      },
      userId: 'u1',
    })
  );
  val(
    await op(stub, id, 'goldApplyRates', {
      input: { rates: [{ karat: 21, ratePerGram: 576_000 }], confirm: true },
      userId: 'u1',
    })
  );
  return stub;
}

beforeAll(async () => {
  setCfBindings(e as unknown as CfBindings);
  await applyD1Migrations(e.PLATFORM_DB, e.TEST_PLATFORM_MIGRATIONS as never);
});

describe('GET /gold-rates: the expiry warning window (server-computed)', () => {
  it('manual rate: no warning at 21 h 59, the warning from 22 h (240 min left), none from 26 h (the block)', async () => {
    await seed('gw-state', { enabled: true, feedEnabled: false, owner: 'o@x.invalid' });
    const at = async (min: number) => {
      await ageRatesTo('gw-state', min);
      return (await GoldRateService.getState('gw-state')).expiry;
    };
    const before = await at(21 * 60 + 59);
    expect(before).toMatchObject({ manual: true, warn: false, expiresInMinutes: 241 });
    const start = await at(22 * 60);
    expect(start).toMatchObject({ manual: true, warn: true, expiresInMinutes: 240 });
    expect(await at(25 * 60 + 59)).toMatchObject({ warn: true, expiresInMinutes: 1 });
    const blocked = await at(26 * 60);
    expect(blocked).toMatchObject({ warn: false, expiresInMinutes: 0 });
    // the existing post-block state is unchanged: the rate reads stale
    expect((await GoldRateService.getState('gw-state')).rates[1]).toMatchObject({
      karat: 21,
      stale: true,
    });
  });

  it('automatic rate on and fresh: no warning; gold pricing off: no warning whatever the age', async () => {
    await seed('gw-auto', { enabled: true, feedEnabled: true, owner: 'o@x.invalid' });
    await ageRatesTo('gw-auto', 10 * 60);
    expect((await GoldRateService.getState('gw-auto')).expiry).toMatchObject({
      automatic: true,
      warn: false,
    });
    await seed('gw-off', { enabled: false, feedEnabled: false, owner: 'o@x.invalid' });
    await ageRatesTo('gw-off', 23 * 60);
    expect((await GoldRateService.getState('gw-off')).expiry.warn).toBe(false);
  });

  it('automatic rate on but the feed has NOT renewed it (stale within the window): the warning shows, by age, after a reload', async () => {
    const stub = await seed('gw-feedstale', {
      enabled: true,
      feedEnabled: false,
      owner: 'o@x.invalid',
    });
    await ageRatesTo('gw-feedstale', 24 * 60); // 2 h left
    // the one-tap: the setting goes on, the fetch fails (every source down)
    const r = await enableAutomaticRate(
      'gw-feedstale',
      { userId: 'u1' },
      {
        fetch: async () => ({ kind: 'down' as const }),
      }
    );
    expect(r.refresh.outcome).toBe('failed');
    const reload = (await GoldRateService.getState('gw-feedstale')).expiry; // a fresh page load
    expect(reload).toMatchObject({ manual: false, automatic: true, warn: true });
    expect(reload.oldestAppliedAt).not.toBeNull();
    // and it is a real block at the limit, feed or not (the gate reads age only)
    void stub;
    await ageRatesTo('gw-feedstale', 26 * 60);
    expect((await GoldRateService.getState('gw-feedstale')).expiry).toMatchObject({
      warn: false,
      expiresInMinutes: 0,
    });
  });
});

/** A feed answering with a 24 k rate that sits where the seeded manual 21 k rate (576000) does, so no jump gate trips. */
const quote = {
  per24kGramPiastres: 658_286,
  fetchedAt: new Date().toISOString(),
  source: 'primary' as const,
  exact: { num: '658286', den: '1' },
  reference: { quotedAt: new Date().toISOString() },
};
const feedUp = () => {
  const calls = { n: 0 };
  return {
    calls,
    fetch: async () => {
      calls.n++;
      return { kind: 'ok' as const, quote };
    },
  };
};

// the feed code path scopes to a store id in uuid form (runInStoreScope)
const TAP = {
  tap2: crypto.randomUUID(),
  tap_twice: crypto.randomUUID(),
  tap_down: crypto.randomUUID(),
  tap_off: crypto.randomUUID(),
};

describe('the one-tap «turn on the automatic rate» prevents the block', () => {
  const order = (stub: ReturnType<typeof stubFor>, id: string) =>
    op(stub, id, 'createOrder', {
      lines: [{ productId: 'gp1', quantity: 1 }],
      shippingAddress: { phone: '01000000001' },
    });

  it('manual rate at T-2h: enable -> a fresh rate is applied for THIS store -> not blocked, no warning left', async () => {
    const stub = await seed(TAP.tap2, {
      enabled: true,
      feedEnabled: false,
      owner: 'o@x.invalid',
      product: true,
    });
    await ageRatesTo(TAP.tap2, 24 * 60); // 2 h left
    expect((await GoldRateService.getState(TAP.tap2)).expiry.warn).toBe(true);
    const feed = feedUp();
    const r = await enableAutomaticRate(TAP.tap2, { userId: 'u1' }, feed);
    expect(r.refresh.outcome).toBe('applied');
    expect(feed.calls.n).toBe(1);
    const st = await GoldRateService.getState(TAP.tap2);
    expect(st.settings.feedEnabled).toBe(true);
    expect(st.expiry.warn).toBe(false);
    for (const rate of st.rates.filter(x => x.ratePerGram !== null)) {
      expect(rate.stale).toBe(false);
      expect(rate.ageMinutes).toBeLessThanOrEqual(1); // the rate the fetch applied, not the 24 h old one
    }
    // the deadline (T+0, 2 h later) is no longer the rate's: it was renewed now, so a gold piece still orders
    await ageRatesTo(TAP.tap2, 60);
    expect((await order(stub, TAP.tap2)).ok).toBe(true);
  });

  it('a second tap right away reuses the fresh rate (no second fetch)', async () => {
    await seed(TAP.tap_twice, { enabled: true, feedEnabled: false, owner: 'o@x.invalid' });
    await ageRatesTo(TAP.tap_twice, 24 * 60);
    const feed = feedUp();
    await enableAutomaticRate(TAP.tap_twice, { userId: 'u1' }, feed);
    const again = await enableAutomaticRate(TAP.tap_twice, { userId: 'u1' }, feed);
    expect(again.refresh.outcome).toBe('applied');
    expect(feed.calls.n).toBe(1);
  });

  it('every source down: reported as failed, the old rate is untouched (no false reassurance)', async () => {
    await seed(TAP.tap_down, { enabled: true, feedEnabled: false, owner: 'o@x.invalid' });
    await ageRatesTo(TAP.tap_down, 24 * 60);
    const r = await enableAutomaticRate(
      TAP.tap_down,
      { userId: 'u1' },
      {
        fetch: async () => ({ kind: 'down' as const }),
      }
    );
    expect(r.refresh.outcome).toBe('failed');
    const st = await GoldRateService.getState(TAP.tap_down);
    expect(st.rates.find(x => x.karat === 21)?.ageMinutes).toBeGreaterThanOrEqual(24 * 60);
  });

  it('gold pricing never set up: nothing to enable (409)', async () => {
    await seed(TAP.tap_off, { enabled: false, feedEnabled: false, owner: 'o@x.invalid' });
    await expect(
      enableAutomaticRate(TAP.tap_off, { userId: 'u1' }, feedUp())
    ).rejects.toMatchObject({
      code: 'GOLD_NOT_ENABLED',
    });
  });
});

describe('the block still happens at the limit (stale-block path)', () => {
  it('a gold piece orders at 25 h 59, and is refused with GOLD_RATE_STALE from 26 h', async () => {
    const stub = await seed('gw-block', {
      enabled: true,
      feedEnabled: false,
      owner: 'o@x.invalid',
      product: true,
    });
    const order = () =>
      op(stub, 'gw-block', 'createOrder', {
        lines: [{ productId: 'gp1', quantity: 1 }],
        shippingAddress: { phone: '01000000001' },
      });
    await ageRatesTo('gw-block', 25 * 60 + 59);
    expect((await order()).ok).toBe(true);
    await ageRatesTo('gw-block', 26 * 60);
    const refused = await order();
    expect(refused).toMatchObject({ ok: false, code: 'GOLD_RATE_STALE', status: 409 });
  });
});

describe('the 4 h warning e-mail (staleness watch)', () => {
  const NOW = new Date(T0 + 400 * 24 * 60 * MIN);
  const ageAt = (id: string, min: number) => ageRatesTo(id, min, NOW.getTime());
  const sent = (storeId: string) => h.emails.filter(m => m.storeId === storeId);

  it('a manual-rate store with NO gold product is selected for the warning', async () => {
    await seed('gw-mail-empty', { enabled: true, feedEnabled: false, owner: 'a@owner.invalid' });
    await ageAt('gw-mail-empty', 22 * 60);
    const rows = await goldRateWatchFor({ data: { alarm: true, storeId: 'gw-mail-empty' } }, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ karat: 21, sells: false });
  });

  it('a karat used only by a VARIANT override counts as sold', async () => {
    // The store's product is 21k; its only 18k piece is a variant override. The watch selection must see the variant's
    // karat too (watchForDoStore looks at `variants.some({ goldKarat })`), or an 18k-only shop is warned as "sells nothing"
    // and never gets the warning its rate needs. The Postgres definer joined variants the same way.
    await seed('gw-variant-karat', {
      enabled: true,
      feedEnabled: false,
      owner: 'v@owner.invalid',
      product: true,
    });
    await runInDurableObject(stubFor('gw-variant-karat'), (_i, s) => {
      // the guard trigger only lets the repricer write a gold-rate row: same flag the seed sets around its product insert
      s.storage.sql.exec(
        `INSERT INTO do_flags (name, value) VALUES ('gold_reprice', 1) ON CONFLICT (name) DO UPDATE SET value = 1`
      );
      s.storage.sql.exec(
        `INSERT INTO product_variants (id, product_id, title, pricing_mode, gold_karat, gold_weight_mg, making_charge_type, making_charge_value, gold_margin_bps, is_active)
         VALUES ('gv1', 'gp1', '18k', 'gold_rate', 18, 2000, 'per_gram', 15000, 0, 1)`
      );
      s.storage.sql.exec(`UPDATE do_flags SET value = 0 WHERE name = 'gold_reprice'`);
    });
    val(
      await op(stubFor('gw-variant-karat'), 'gw-variant-karat', 'goldApplyRates', {
        input: {
          rates: [
            { karat: 21, ratePerGram: 576_000 },
            { karat: 18, ratePerGram: 500_000 },
          ],
          confirm: true,
        },
        userId: 'u1',
      })
    );
    await ageAt('gw-variant-karat', 22 * 60);
    const rows = await goldRateWatchFor(
      { data: { alarm: true, storeId: 'gw-variant-karat' } },
      NOW
    );
    expect(rows.map(r => [r.karat, r.sells]).sort()).toEqual([
      [18, true],
      [21, true],
    ]);
  });

  it('warns once per rate (no product), pauses nothing, and a P1 never fires for a store that sells nothing', async () => {
    h.alerts.length = 0;
    await seed('gw-mail-one', { enabled: true, feedEnabled: false, owner: 'b@owner.invalid' });
    await ageAt('gw-mail-one', 22 * 60);
    await watchTick('gw-mail-one', NOW);
    await watchTick('gw-mail-one', NOW); // the next hourly run: deduped
    expect(sent('gw-mail-one')).toEqual([
      { storeId: 'gw-mail-one', kind: 'warning', to: 'b@owner.invalid' },
    ]);
    await ageAt('gw-mail-one', 26 * 60);
    await watchTick('gw-mail-one', NOW);
    expect(sent('gw-mail-one')).toHaveLength(1); // nothing is blocked on a store that sells no gold
    expect(h.alerts).toEqual([]);
  });

  it('nothing before the window: no warning at 21 h 59', async () => {
    await seed('gw-mail-early', { enabled: true, feedEnabled: false, owner: 'c@owner.invalid' });
    await ageAt('gw-mail-early', 21 * 60 + 59);
    await watchTick('gw-mail-early', NOW);
    expect(sent('gw-mail-early')).toEqual([]);
  });

  it('a store that sells gold gets the warning, then the "selling paused" e-mail + store P1 at 26 h', async () => {
    await seed('gw-mail-sells', {
      enabled: true,
      feedEnabled: false,
      owner: 'd@owner.invalid',
      product: true,
    });
    await ageAt('gw-mail-sells', 22 * 60);
    await watchTick('gw-mail-sells', NOW);
    await ageAt('gw-mail-sells', 26 * 60);
    await watchTick('gw-mail-sells', NOW);
    expect(sent('gw-mail-sells').map(m => m.kind)).toEqual(['warning', 'blocked']);
    expect(h.alerts.filter(a => a.scope === 'store')).toHaveLength(1);
  });

  it('no valid owner address: nothing is queued and the warning is NOT marked sent; once an address exists it goes out', async () => {
    await seed('gw-mail-noaddr', { enabled: true, feedEnabled: false, owner: null });
    await ageAt('gw-mail-noaddr', 22 * 60);
    await watchTick('gw-mail-noaddr', NOW);
    expect(sent('gw-mail-noaddr')).toEqual([]);
    h.owners.set('owner-gw-mail-noaddr', 'not-an-address');
    await watchTick('gw-mail-noaddr', NOW);
    expect(sent('gw-mail-noaddr')).toEqual([]);
    h.owners.set('owner-gw-mail-noaddr', 'e@owner.invalid');
    await watchTick('gw-mail-noaddr', NOW);
    expect(sent('gw-mail-noaddr')).toHaveLength(1);
  });

  it('a store that never set gold pricing up (no settings, no rates) or has it switched off gets no gold e-mail', async () => {
    h.alerts.length = 0;
    for (const id of ['gw-mail-never', 'gw-mail-off']) {
      if (id === 'gw-mail-off')
        await seed(id, { enabled: false, feedEnabled: false, owner: 'g@owner.invalid' });
      else {
        await e.PLATFORM_DB.prepare(
          "INSERT INTO stores (id, name, slug, owner_id, storage_backend, status, created_at, updated_at) VALUES (?1, ?1, ?1, 'o', 'do', 'active', ?2, ?2)"
        )
          .bind(id, T0)
          .run();
        await stubFor(id).seed({
          products: [],
          store: {
            id,
            slug: id,
            name: id,
            currency: 'EGP',
            ownerId: 'o',
            createdAt: T0,
            updatedAt: T0,
          },
        });
        h.owners.set('o', 'never@owner.invalid');
      }
      await ageAt(id, 22 * 60).catch(() => undefined);
      expect(await goldRateWatchFor({ data: { alarm: true, storeId: id } }, NOW)).toEqual([]);
      await watchTick(id, NOW);
      expect(sent(id)).toEqual([]);
    }
  });

  it('a store that closed or was deleted is not warned', async () => {
    await seed('gw-mail-closed', { enabled: true, feedEnabled: false, owner: 'f@owner.invalid' });
    await e.PLATFORM_DB.prepare("UPDATE stores SET status = 'suspended' WHERE id = ?1")
      .bind('gw-mail-closed')
      .run();
    await runInDurableObject(stubFor('gw-mail-closed'), (_i, s) => {
      s.storage.sql.exec("UPDATE store_profile SET status = 'suspended'");
    });
    await ageAt('gw-mail-closed', 22 * 60);
    await watchTick('gw-mail-closed', NOW);
    expect(sent('gw-mail-closed')).toEqual([]);
  });
});
