/**
 * Ruling RESOLVE-SWR-2 guard (from #909): the storefront may use a remembered store lookup for up to 6 h, so every write of
 * a store's status, plan, address or deletion must clear it. `bustStoreCaches` does: it purges the shop's addresses and
 * `layout:<id>`, the two things the lookup is checked against. This scan fails when a file writes one of those columns and
 * neither clears the caches nor is named below with the file that does.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { epochKeysForTag } from '../../apps/web/store-edge-cache';

const SRC = path.resolve(__dirname, '../../apps/api/src');
const read = (f: string) => readFileSync(path.join(SRC, f), 'utf8');
const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(
  f => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.includes('__tests__')
);

const WRITE =
  /\b(storeUpdate|storeUpdateMany|updateStoreThrough|storeUpdateOnDo)\(|\.store\.(update|updateMany|upsert|delete|deleteMany)\(|UPDATE\s+"?stores"?\s/;
const COLUMN =
  /\b(status|slug|domain|domainStatus|deletedAt|billingSuspendedReason|plan)\s*:|data:\s*\{[^}\n]*\b(status|slug|domain|deletedAt|plan)\b|SET\s+"?(status|slug|plan|domain|deleted_at)"?\s*=/;
const CLEARS = /\b(bustStoreCaches|bustStoreCachesById)\(/;

/** Files that write such a column and leave the clearing to another file. */
const DELEGATED: Record<string, { via: string; why: string }> = {
  'services/store-domain.service.ts': {
    via: 'services/domain-claim.service.ts',
    why: 'calls DomainClaimService.afterDomainChanged',
  },
  'lib/store-directory-sync.ts': {
    via: 'services/store.service.ts',
    why: 'the D1 copy of a write that store.service.ts clears; never the first writer',
  },
  'lib/store-tombstone.ts': {
    via: 'lib/store-directory-reconcile.ts',
    why: 'builds the SQL only; run by the reconciler (purgeRepaired) and by the D1 copy above',
  },
};

function writesColumn(src: string): boolean {
  const lines = src.split('\n');
  return lines.some(
    (l, i) =>
      !/^\s*(\*|\/\/)/.test(l) && WRITE.test(l) && COLUMN.test(lines.slice(i, i + 14).join('\n'))
  );
}

describe('a changed store is never served from a remembered lookup', () => {
  it('every writer of status, plan, address or deletion clears the caches', () => {
    const writers = files.filter(f => writesColumn(read(f)));
    for (const known of [
      'services/store.service.ts',
      'services/plan.service.ts',
      'services/billing/account.service.ts',
      'services/billing/subscription-billing.service.ts',
      'lib/store-directory-reconcile.ts',
    ])
      expect(writers, 'the scan is not empty').toContain(known);
    expect(
      writers.filter(
        f => !CLEARS.test(read(f)) && !(DELEGATED[f] && CLEARS.test(read(DELEGATED[f].via)))
      )
    ).toEqual([]);
  });

  it('every plan write of the billing service is followed by an effect that clears the caches', () => {
    const lines = read('services/billing/subscription-billing.service.ts').split('\n');
    const missing = lines.flatMap((l, i) =>
      /\bawait applyPlan\(/.test(l) &&
      !/kind: '(plan_changed|downgraded)'/.test(lines.slice(i, i + 28).join('\n'))
        ? [i + 1]
        : []
    );
    expect(missing).toEqual([]);
  });

  it('what bustStoreCaches purges is what the lookup is checked against', () => {
    const src = read('services/store.service.ts');
    const body = src.slice(src.indexOf('export async function bustStoreCaches('));
    expect(body.slice(0, body.indexOf('\n}\n'))).toMatch(
      /revalidateStorefront\(\{ slug, domain, tags: \[`layout:\$\{storeId\}`/
    );
    expect(epochKeysForTag('layout:store-a-id')).toContain('store/store-a-id');
    // a www address and its bare form are one purge key
    expect(epochKeysForTag('store-domain:www.shop.example')).toEqual(['host/shop.example']);
  });
});
