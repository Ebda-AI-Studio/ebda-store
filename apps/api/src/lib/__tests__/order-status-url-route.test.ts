import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('register row 3252: the status link reaches only the merchant side of the order read', () => {
  it('GET /stores/:storeId/orders/:id signs the link inside the store-viewer branch, and the shopper answer stays redacted', () => {
    const src = readFileSync(join(__dirname, '../../routes/order.routes.ts'), 'utf8');
    const i = src.indexOf('statusUrl = orderStatusUrl(store, storeId, order)');
    expect(i).toBeGreaterThan(0);
    expect(src.slice(i - 400, i)).toContain('if (isStoreViewer)');
    expect(src.replace(/\s+/g, ' ')).toContain(
      'order: isStoreViewer ? { ...order, ...(statusUrl ? { statusUrl } : {}) } : redactOrderForCustomer(order)'
    );
  });
});
