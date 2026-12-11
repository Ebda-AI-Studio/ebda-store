/**
 * Ruling RESOLVE-SWR-2: the product page says whether the shop takes cash on delivery, and that answer is kept with the
 * cached page. So every payment-settings write must purge the shop's storefront pages; `PaymentService.clearCache` does it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const revalidate = vi.hoisted(() => vi.fn());
vi.mock('../../apps/api/src/lib/revalidate-storefront', async importOriginal => ({
  ...(await importOriginal<object>()),
  revalidateStorefront: revalidate,
}));

import { PaymentService } from '../../apps/api/src/services/payment.service';

const SRC = path.resolve(__dirname, '../../apps/api/src');
/** Writes that cannot change what a shopper is offered. */
const NOT_AN_OFFER_CHANGE: Record<string, string> = {
  'services/provisioning.service.ts': 'creates the store: no page exists yet',
  'services/payment-providers/provider-health.ts': 'writes the health columns only',
};

beforeEach(() => revalidate.mockClear());

describe('payment settings reach the cached storefront pages', () => {
  it('clearing one store purges that store and no other', () => {
    PaymentService.clearCache('store-a-id');
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(revalidate).toHaveBeenCalledWith({ tags: ['layout:store-a-id'] });
  });

  it('clearing the whole in-memory cache purges no pages', () => {
    PaymentService.clearCache();
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('every file that writes payment settings ends in clearCache', () => {
    const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(
      f => f.endsWith('.ts') && !f.endsWith('.test.ts')
    );
    const writers = files.filter(f =>
      /paymentConfig\s*\.(create|update|updateMany|upsert|delete|deleteMany)\(/.test(
        readFileSync(path.join(SRC, f), 'utf8')
      )
    );
    expect(writers).toContain('routes/payment-settings.routes.ts'); // the scan is not empty
    expect(writers).toContain('services/onboarding.service.ts');
    const missing = writers.filter(
      f =>
        !NOT_AN_OFFER_CHANGE[f] &&
        !readFileSync(path.join(SRC, f), 'utf8').includes('PaymentService.clearCache(')
    );
    expect(missing).toEqual([]);
  });
});
