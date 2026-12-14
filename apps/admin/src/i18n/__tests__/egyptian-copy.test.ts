import { describe, expect, it } from 'vitest';
import ar from '../messages/ar.json';
import en from '../messages/en.json';

const get = (key: string): string => {
  const v = key
    .split('.')
    .reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], ar);
  if (typeof v !== 'string') throw new Error(`missing ar key ${key}`);
  return v;
};

// Live QA 2026-11-17 (K2/C2/C3/S2): rows that shipped as formal MSA. Each must stay Egyptian.
const MSA = /الذين|اللذين|لا تحتاج|سيصل|ستحتاج|انقر|إذا |لماذا|كحد أقصى|يمكن |لن تُ|لم يُ|ضمن/;
const K2_KEYS = [
  'customers.page.subtitle',
  'billing.subtitle',
  'billing.instapay.qrHint',
  'domain.page.wwwAutoAttachedMessage',
  'pwa.benefits.title',
  'pwa.benefits.install.description',
  'components.imageUpload.browse',
  'account.security.disableDescription',
  'account.security.passkeys.description',
  'products.edit.fields.searchTermsHint',
  'staff.page.subtitle',
];

describe('admin AR copy is Egyptian (QA 2026-11-17)', () => {
  it.each(K2_KEYS)('%s has no formal-MSA markers', key => {
    expect(get(key)).not.toMatch(MSA);
  });

  it('C2: product media hint states one ratio (the {ratio} placeholder main renders), no contradicting 1000×1000', () => {
    for (const k of ['products.edit.fields.mediaSizeHint', 'products.new.fields.mediaSizeHint']) {
      expect(get(k)).toContain('{ratio}');
      expect(get(k)).not.toMatch(/1000\s*×\s*1000/);
    }
  });

  it('C3: per-field AI button is an action label', () => {
    expect(get('products.aiFieldBadge.switchToAiLabel')).not.toContain('التحويل');
  });

  it('S2: SEO answer-engine placeholder is not a bare English sentence', () => {
    expect(get('seo.page.aeoPlaceholderEn')).toMatch(/[؀-ۿ]/);
  });

  // Review 2026-12-14 (#897): the tone changes, the meaning does not.
  it('provider confirmation says gateways REVIEW requests (en: review), never that they reject them', () => {
    const k = 'orders.detail.refundViaProvider.modalBodyIntro';
    expect(get(k)).toContain('بتراجع');
    expect(get(k)).not.toContain('ترفض');
  });

  it('wallet amount error states the same decimals limit as en and majorToMinor (2)', () => {
    const k = 'customers.detail.wallet.modal.invalidAmount';
    const enText = k
      .split('.')
      .reduce<unknown>((o, p) => (o as Record<string, unknown>)[p], en) as string;
    expect(enText).toContain('2 decimals');
    expect(get(k)).toContain('برقمين');
    expect(get(k)).not.toMatch(/3|ثلاث/);
  });
});
