/**
 * Binds the assistant-change rules to the real tool list, so a new write tool or a new price-bearing product field cannot ship unclassified.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@ebda/database', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) }),
}));
vi.mock('@api/middleware/security', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { ADMIN_WRITE_TOOL_NAMES, getWriteToolSpec } from '@api/mcp/tools/admin-write.tools';
import {
  CHANGE_CLASS,
  PRODUCT_OTHER_KEYS,
  PRODUCT_UNDOABLE_KEYS,
} from '@api/mcp/agent-change/adapters';
import { PRODUCT_DERIVED_PRICE_KEYS, PRODUCT_PRICE_KEYS } from '@api/mcp/agent-change/risk';
import { productFieldKeys } from '@api/routes/product.routes';

const read = (rel: string) => readFileSync(join(__dirname, '../../apps/api/src', rel), 'utf8');

describe('every write tool is classified', () => {
  it('CHANGE_CLASS names exactly the registered write tools', () => {
    expect(Object.keys(CHANGE_CLASS).sort()).toEqual([...ADMIN_WRITE_TOOL_NAMES].sort());
  });
  it('a delete, cancel, pay-back or return decision always waits; nothing destructive is instant', () => {
    for (const name of ADMIN_WRITE_TOOL_NAMES) {
      const spec = getWriteToolSpec(name)!;
      if (spec.destructive) expect(CHANGE_CLASS[name], name).toBe('pending');
    }
    for (const n of [
      'admin_approve_return',
      'admin_reject_return',
      'admin_delete_product',
      'admin_delete_coupon',
    ])
      expect(CHANGE_CLASS[n], n).toBe('pending');
  });
});

describe('every product field is classified for the price rules and undo', () => {
  it('each key of the product schema is a price key, an undoable scalar or a named other key', () => {
    const known = new Set<string>([
      ...PRODUCT_PRICE_KEYS,
      ...PRODUCT_DERIVED_PRICE_KEYS,
      ...PRODUCT_UNDOABLE_KEYS,
      ...PRODUCT_OTHER_KEYS,
    ]);
    const unclassified = productFieldKeys.filter(k => !known.has(k));
    expect(
      unclassified,
      `classify these product fields in agent-change/adapters.ts: ${unclassified.join(', ')}`
    ).toEqual([]);
  });
  it('a price-bearing key that is not judged would be caught: variants are not writable through the update schema', () => {
    expect(productFieldKeys).not.toContain('variants');
  });
});

describe('no path runs a tool without the decision', () => {
  it('spec.run is called only by the engine', () => {
    for (const f of [
      'mcp/merchant-write.ts',
      'routes/agent-activity.routes.ts',
      'mcp/tools/admin-change-requests.tools.ts',
    ])
      expect(read(f), f).not.toMatch(/\.run\(/);
    expect(read('mcp/agent-change/engine.ts').match(/spec\.run\(/g)?.length).toBe(1);
  });
  it('the approve route takes the merchant session only: no key header is read by it', () => {
    const route = read('routes/agent-activity.routes.ts');
    expect(route).toContain('authenticate');
    expect(route).not.toMatch(/x-merchant-key|MERCHANT_KEY_HEADER|verifyMerchantKey/);
  });
});
