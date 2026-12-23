/**
 * A store read on a Durable Object store serves five owner fields (DO_STORE_OWNER_FIELDS) and refuses any other. It used to answer
 * `undefined`, and the owner's setup mails were silently never sent. This lists every `owner: { select }` in the API, so a new
 * field is seen here and not as a 501 in production.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const SERVED = ['email', 'emailVerified', 'firstName', 'id', 'lastName'];

function ownerSelects(): Record<string, string[]> {
  const files = execFileSync('git', ['ls-files', 'apps/api/src'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(f => f.endsWith('.ts') && !f.includes('test'));
  const out: Record<string, string[]> = {};
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    for (const m of src.matchAll(/\bowner:\s*\{\s*select\b:?\s*(\{[^}]*\})?/g)) {
      const fields = [...(m[1] ?? '').matchAll(/(\w+):\s*true/g)].map(x => x[1]);
      const key = f.replace('apps/api/src/', '');
      out[key] = [...new Set([...(out[key] ?? []), ...fields])].sort();
    }
  }
  return out;
}

describe('owner fields asked of a store read', () => {
  const found = ownerSelects();

  it('the served fields are the ones the delegate names', () => {
    const src = readFileSync(join(ROOT, 'apps/api/src/lib/repo-factory.ts'), 'utf8');
    const list = /DO_STORE_OWNER_FIELDS: readonly string\[\] = \[([^\]]*)\]/.exec(src)?.[1] ?? '';
    expect([...list.matchAll(/'(\w+)'/g)].map(x => x[1]).sort()).toEqual(SERVED);
  });

  it('every present use is listed', () => {
    expect(Object.keys(found).sort()).toEqual([
      'lib/customer-self-erased-notify.ts',
      'lib/inngest/functions/gold-rate-feed-fetch.ts',
      'lib/inngest/functions/gold-rate-staleness-watch.ts',
      'lib/inngest/functions/webhook-delivery.ts',
      'lib/online-on-cash-notify.ts',
      'routes/admin.routes.ts',
      'routes/store.routes.ts',
      'services/billing/addons.service.ts',
      'services/billing/billing-notify.ts',
      'services/billing/reminders.service.ts',
      'services/billing/subscription-billing.service.ts',
      'services/email.service.ts',
      'services/inventory/low-stock-scan.service.ts',
      'services/lifecycle-emails.service.ts',
      // `select` is a variable there (first and last name)
      'services/page-builder.service.ts',
      'services/plan-limit.service.ts',
      'services/provider-activation.service.ts',
      'services/provisioning.service.ts',
      'services/shipping-carrier.service.ts',
      'services/store.service.ts',
    ]);
  });

  it('none asks for a field that is not served; `acquisition` is asked of a Postgres store only', () => {
    const extra = Object.entries(found).flatMap(([f, fields]) =>
      fields.filter(x => !SERVED.includes(x)).map(x => `${f}: ${x}`)
    );
    expect(extra).toEqual(['services/store.service.ts: acquisition']);
    expect(readFileSync(join(ROOT, 'apps/api/src/services/store.service.ts'), 'utf8')).toContain(
      'opts.includeAcquisition === true && !(await storeWritesToDo(storeId))'
    );
  });
});
