import { describe, expect, it } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';

// D09-033 (canon rule 17): "resolvers throw/404 on an unresolved id". An unresolved, empty or malformed store id on EVERY StoreDO
// entry point must be refused, never defaulted to "the first store" and never bind the instance. Part of the tenant-scope mutation
// proof (scripts/ci/tenant-scope-mutation.mjs removes the id check and this file must go red).
const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const BAD_IDS: unknown[] = [undefined, null, '', ' ', '../other', 'a b', 'x'.repeat(200)];

describe('unresolved store id is refused (D09-033)', () => {
  it('every entry point answers a refusal for a bad id and the DO stays unbound', async () => {
    const stub = e.STORE_DO.get(e.STORE_DO.idFromName('unresolved-probe'));
    // The refusal must be the ID check's own: the reads and writes throw it (404) across the RPC, the named operations answer it.
    // Any other error (bad arguments, a broken query) is not a refusal of the id.
    const thrown = async (call: () => Promise<unknown>): Promise<string> => {
      try {
        return `answered ${JSON.stringify(await call())}`;
      } catch (err) {
        return (err as Error).message;
      }
    };
    const query = (id: unknown) =>
      stub.query(id as never, [{ model: 'Product', op: 'findMany' }] as never);
    for (const bad of BAD_IDS) {
      const what = `bad id ${JSON.stringify(bad)}`;
      expect(await thrown(() => query(bad)), what).toBe('PRODUCT_NOT_FOUND');
      expect(
        await thrown(() =>
          stub.mutate(
            bad as never,
            { ops: [{ model: 'BlogPost', op: 'deleteMany', args: {} }] } as never
          )
        ),
        what
      ).toBe('PRODUCT_NOT_FOUND');
      const notFound = { ok: false, code: 'STORE_NOT_FOUND', status: 404 };
      expect(await stub.stockOp(bad as never, 'adjustProduct', '{}' as never), what).toMatchObject(
        notFound
      );
      expect(await stub.moneyOp(bad as never, 'cancel', '{}' as never), what).toMatchObject(
        notFound
      );
    }
    const bound = await runInDurableObject(
      stub,
      (_i, s) =>
        s.storage.sql.exec("SELECT count(*) AS n FROM _identity WHERE k = 'store_id'").one().n
    );
    expect(bound).toBe(0);
    // control: the same read with a good id is served, so the entry point under test is there and working
    expect(await query('unresolved-probe')).toMatchObject({ ok: true });
  });
});
