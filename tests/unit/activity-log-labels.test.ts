/**
 * QA 2026-12-14: the store Settings > Activity log showed raw keys (STORE_ACTIVITY_VIEWED, shipping_carrier_config.default_set,
 * provider_activation.test_run, gold_rate.set) in EN and AR. It now uses the audit label map the platform log uses; a key with no label
 * shows the words of the key, never the raw dotted/upper-case key.
 */
import { describe, it, expect } from 'vitest';
import en from '../../apps/admin/src/i18n/messages/en.json';
import ar from '../../apps/admin/src/i18n/messages/ar.json';
import {
  activityActionLabel,
  activityEntityLabel,
  humanizeAuditKey,
} from '../../apps/admin/src/lib/audit-labels';

type Messages = {
  audit: {
    actionLabels: Record<string, string>;
    entityLabels: Record<string, string>;
    actionOther: string;
    entityOther: string;
  };
};
const lookup = (m: Messages) => {
  const t = ((key: string) => {
    const [a, b] = key.split('.');
    if (b) return (m.audit as never as Record<string, Record<string, string>>)[a][b];
    return (m.audit as never as Record<string, string>)[a];
  }) as ((key: string) => string) & { has: (key: string) => boolean };
  t.has = (key: string) => {
    const [a, b] = key.split('.');
    return b ? b in ((m.audit as never as Record<string, Record<string, string>>)[a] ?? {}) : false;
  };
  return t;
};

const RAW = [
  'STORE_ACTIVITY_VIEWED',
  'shipping_carrier_config.default_set',
  'shipping_carrier_config.connection_tested',
  'provider_activation.self_activated',
  'provider_activation.test_run',
  'gold_rate.set',
];

describe('store activity log labels', () => {
  for (const [name, m] of [
    ['en', en],
    ['ar', ar],
  ] as const) {
    it(`${name}: every raw key seen in the QA has a human label (not the raw key)`, () => {
      const t = lookup(m as unknown as Messages);
      for (const raw of RAW) {
        const label = activityActionLabel(raw, t);
        expect(label).not.toBe(raw);
        expect(label).not.toMatch(/[._]|^[A-Z_]+$/);
        expect(m.audit.actionLabels[raw.toLowerCase().replace(/[^a-z0-9]+/g, '_')]).toBe(label);
      }
    });
  }

  it('a key with no label shows its words, never the raw key', () => {
    const t = lookup(en as unknown as Messages);
    expect(activityActionLabel('catalog.bulk_price_updated', t)).toBe('Catalog bulk price updated');
    expect(activityEntityLabel('gold_rate', t)).toBe('Gold rate');
    expect(humanizeAuditKey('jumpBps')).toBe('Jump bps');
    expect(activityActionLabel('', t)).toBe('Other action');
  });
});
