/** Register 3375 (d): two merchant buttons said less than they do. «Draft PO» is an abbreviation; the low-stock button did not say it sends an e-mail. */
import { describe, expect, it } from 'vitest';
import en from './messages/en.json';

/** Every string in the English messages whose key path ends with `suffix`. */
function valuesAt(suffix: string): string[] {
  const out: string[] = [];
  const walk = (o: unknown, p: string) => {
    if (typeof o === 'string') {
      if (p.endsWith(suffix)) out.push(o);
    } else if (o && typeof o === 'object')
      for (const [k, v] of Object.entries(o)) walk(v, p ? `${p}.${k}` : k);
  };
  walk(en, '');
  return out;
}

describe('merchant button copy (3375 d)', () => {
  it('the reorder card button says what it does, in the words the Arabic one already uses', () => {
    const hits = valuesAt('.card.draftPo');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits).not.toContain('Draft PO');
    for (const h of hits) expect(h).toBe('Create purchase order');
  });

  it('the low-stock button says it sends an e-mail', () => {
    const hits = valuesAt('.lowStockScanNow');
    expect(hits.length).toBeGreaterThan(0);
    for (const h of hits) expect(h.toLowerCase()).toContain('email');
  });
});
