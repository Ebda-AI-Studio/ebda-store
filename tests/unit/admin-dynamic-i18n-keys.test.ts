/**
 * Every i18n key the admin builds at RUNTIME for the finance/insights copy (a template literal over an enum value) must exist,
 * non-empty, in BOTH catalogues. The value lists come from the Prisma enums (packages/cf-schema/generated/prisma-meta.json,
 * generated from schema.prisma) and from journal-memo.ts itself, never from a hand-typed list, so a new enum member or a
 * deleted catalogue key fails here.
 *
 * Families covered (call sites):
 *   finance.anomalies  severity.<AnomalySeverity>, metric.<AnomalyMetric>   finance/dashboard/page.tsx, finance/anomalies/page.tsx
 *   finance.anomalies  scope.<AnomalyScope>                                  finance/anomalies/page.tsx
 *   finance.journal    sourceLabel.<JournalEntrySource>                      finance/journal/page.tsx + [entryId]/page.tsx
 *   finance.journal    memoKnown.<template>                                  lib/journal-memo.ts
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalSourceKey, MEMO_KNOWN_KEYS } from '../../apps/admin/src/lib/journal-memo';

const root = join(__dirname, '..', '..');
const read = (p: string) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const meta = read('packages/cf-schema/generated/prisma-meta.json').enums as Record<
  string,
  string[]
>;
const catalogues = {
  en: read('apps/admin/src/i18n/messages/en.json'),
  ar: read('apps/admin/src/i18n/messages/ar.json'),
};

const lookup = (cat: any, namespace: string, key: string): unknown =>
  `${namespace}.${key}`.split('.').reduce((o, k) => (o == null ? o : o[k]), cat);

const families: Array<[string, string, string[]]> = [
  ['finance.anomalies', 'severity', meta.AnomalySeverity],
  ['finance.anomalies', 'metric', meta.AnomalyMetric],
  ['finance.anomalies', 'scope', meta.AnomalyScope],
  ['finance.journal', 'sourceLabel', meta.JournalEntrySource],
  ['finance.journal', 'memoKnown', MEMO_KNOWN_KEYS],
];

describe('dynamic admin i18n key families resolve in ar and en', () => {
  it('the enum sources are non-empty (the test would otherwise pass vacuously)', () => {
    for (const [, , values] of families) expect(values.length).toBeGreaterThan(0);
  });

  for (const [namespace, prefix, values] of families) {
    for (const locale of ['en', 'ar'] as const) {
      it(`${namespace}.${prefix}.* exists in ${locale}`, () => {
        const missing = values.filter(v => {
          const text = lookup(catalogues[locale], namespace, `${prefix}.${v}`);
          return typeof text !== 'string' || text.trim() === '';
        });
        expect(missing).toEqual([]);
      });
    }
  }

  it('journalSourceKey knows every JournalEntrySource', () => {
    for (const s of meta.JournalEntrySource) expect(journalSourceKey(s)).toBe(`sourceLabel.${s}`);
  });
});
