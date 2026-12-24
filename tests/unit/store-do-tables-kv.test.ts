/**
 * The store object's first key-value write (the status revision) makes a hidden table the SQL API refuses to read. A backup or an
 * erasure that lists it would fail for that store. Cloudflare's docs call it `__cf_kv`, the workerd source `_cf_KV`.
 */
import { describe, expect, it } from 'vitest';

import { storeTables } from '../../apps/api/src/cf/store-do/tables';

describe('the hidden key-value table is never a store table', () => {
  it('leaves both spellings out', () => {
    const sql = {
      exec: () => ({
        toArray: () => [
          { name: '__cf_kv' },
          { name: '_cf_KV' },
          { name: '__cf_kv_notes' },
          { name: 'orders' },
        ],
      }),
    };
    expect(storeTables(sql)).toEqual(['__cf_kv_notes', 'orders']);
  });
});
