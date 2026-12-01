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
    // A refusal is either a rejected call (StoreError 404 / StoreMismatch thrown across the RPC) or an `ok: false` answer; anything else served data.
    const refused = async (call: () => Promise<unknown>): Promise<boolean> => {
      try {
        const a = (await call()) as { ok?: boolean } | undefined;
        return a?.ok === false;
      } catch {
        return true;
      }
    };
    for (const bad of BAD_IDS) {
      const calls: Array<() => Promise<unknown>> = [
        () => stub.query(bad as never, [{ model: 'Product', op: 'findMany' }] as never),
        () =>
          stub.mutate(
            bad as never,
            {
              ops: [{ model: 'BlogPost', op: 'deleteMany', args: {} }],
            } as never
          ),
        () => stub.stockOp(bad as never, 'adjustProduct', '{}' as never),
        () => stub.moneyOp(bad as never, 'cancel', '{}' as never),
      ];
      for (const call of calls) {
        expect(await refused(call), `bad id ${JSON.stringify(bad)} must be refused`).toBe(true);
      }
    }
    const bound = await runInDurableObject(
      stub,
      (_i, s) =>
        s.storage.sql.exec("SELECT count(*) AS n FROM _identity WHERE k = 'store_id'").one().n
    );
    expect(bound).toBe(0);
  });
});
