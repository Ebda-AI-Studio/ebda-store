import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { descriptionLabel, tierLabel, typeLabel } from './loyalty-words';

describe('every loyalty ledger type has an English and an Arabic label (a raw key reached a shopper, 2026-12-21)', () => {
  const schema = readFileSync(
    path.resolve(__dirname, '../../../../../../packages/database/prisma/schema.prisma'),
    'utf8'
  );
  const body = /enum LoyaltyTransactionType \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? '';
  const types = body
    .split('\n')
    .map(l => l.replace(/\/\/.*/, '').trim())
    .filter(Boolean);
  it('the enum was read (not an empty list)', () => {
    expect(types.length).toBeGreaterThanOrEqual(11);
    expect(types).toContain('tier_changed');
  });
  it.each(types)('%s: English label is not the raw key, Arabic label is Arabic', type => {
    const en = typeLabel(type, 'en');
    const ar = typeLabel(type, 'ar');
    expect(en).not.toBe(type.replace(/_/g, ' '));
    expect(ar).toMatch(/[\u0600-\u06FF]/);
  });
});

describe('points page words (register 3356)', () => {
  it('names the tier in the shop language', () => {
    expect(tierLabel('silver', 'ar')).toBe('فضي');
    expect(tierLabel('Silver', 'en')).toBe('Silver');
    expect(tierLabel('vip', 'ar')).toBe('Vip');
  });

  it('turns the stored type key into a phrase', () => {
    expect(typeLabel('earn_purchase', 'ar')).toBe('نقط من أوردر');
    expect(typeLabel('earn_purchase', 'en')).toBe('Earned on an order');
    expect(typeLabel('something_new', 'en')).toBe('something new');
  });

  it('names the tier-change row in both languages, never the raw English «tier changed» (register 3500)', () => {
    expect(typeLabel('tier_changed', 'ar')).toBe('المستوى اتغيّر');
    expect(typeLabel('tier_changed', 'ar')).not.toMatch(/[A-Za-z]/);
    expect(typeLabel('tier_changed', 'en')).toBe('Tier changed');
  });

  it('never shows the raw refund-revoke tag or an English stored sentence in Arabic', () => {
    expect(descriptionLabel('refund-revoke:abc-123', 'ar')).not.toMatch(/refund-revoke|abc-123/);
    expect(descriptionLabel('refund-revoke:abc-123', 'en')).not.toMatch(/abc-123/);
    expect(descriptionLabel('Points earned from order (1.5x multiplier)', 'ar')).toBe(
      'نقط من أوردر (مضاعف ×1.5)'
    );
    // the stored earn base is bookkeeping and never shown, in either language
    expect(
      descriptionLabel('Points earned from order (1x multiplier) [earn-base:100000]', 'en')
    ).toBe('Points earned from order (1x multiplier)');
    expect(
      descriptionLabel('Points earned from order (1x multiplier) [earn-base:100000]', 'ar')
    ).toBe('نقط من أوردر (مضاعف ×1)');
    expect(descriptionLabel('Tier bronze → silver (from order earn)', 'ar')).toContain('فضي');
    expect(descriptionLabel('Redeemed 100 points for 10.00 EGP discount', 'ar')).toBe(
      'استبدلت 100 نقطة بخصم 10.00 ج.م'
    );
    expect(descriptionLabel('120 points expired', 'ar')).toBe('120 نقطة انتهت صلاحيتها');
  });

  it('keeps an unknown sentence as it is and a missing one as a dash', () => {
    expect(descriptionLabel('Gift from the owner', 'ar')).toBe('Gift from the owner');
    expect(descriptionLabel(undefined, 'ar')).toBe('-');
  });
});
