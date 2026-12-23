/**
 * The journal's line texts were English in the Arabic admin ("Sales revenue (net of discount)", "Cash on delivery fee",
 * "Order … payment"; live check, 2026-12-22). What is shown is translated; the stored line stays as it is.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lineMemoForLocale } from '../../apps/admin/src/lib/journal-memo';

const root = join(__dirname, '..', '..');
const ar = JSON.parse(readFileSync(join(root, 'apps/admin/src/i18n/messages/ar.json'), 'utf8'))
  .finance.journal as Record<string, any>;

const t = (key: string, values: Record<string, string> = {}) => {
  const text = key.split('.').reduce<any>((o, k) => o?.[k], ar) as string | undefined;
  if (text === undefined) throw new Error(`no message ${key}`);
  return text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
};
const show = (lineMemo: string, source = 'order') =>
  lineMemoForLocale({ lineMemo }, 'ar', t, source);

describe('journal line texts in the Arabic admin', () => {
  it.each([
    ['Order ORD-1 payment', 'دفع الطلب ORD-1'],
    ['Sales revenue (net of discount)', 'إيرادات المبيعات (بعد الخصم)'],
    ['Sales revenue (net of discount — coupon EID10)', 'إيرادات المبيعات (بعد خصم الكوبون EID10)'],
    ['Cash on delivery fee', 'رسوم الدفع عند الاستلام'],
    ['COGS — Cotton scarf × 2', 'تكلفة البضاعة المباعة — Cotton scarf × 2'],
    ['Order ORD-1 refund to customer wallet', 'استرداد الطلب ORD-1 لمحفظة العميل'],
    ['Payout fee (REF-9)', 'الرسوم المخصومة من التحويل (REF-9)'],
    ['Payout fee', 'الرسوم المخصومة من التحويل'],
    ['damage — ADJ-3', 'تلف — ADJ-3'],
    ['Order ORD-1 partial refund to customer wallet', 'استرداد جزء من الطلب ORD-1 لمحفظة العميل'],
    ['Order ORD-1 partial refund as store credit', 'استرداد جزء من الطلب ORD-1 كرصيد في المتجر'],
  ])('%s', (stored, shown) => {
    expect(show(stored)).toBe(shown);
  });

  // Texts a helper receives as an argument (legLine, line, legMemo, the debit list): the guard below cannot see them.
  it.each([
    'Order 7 partial refund',
    'Order 7 partial refund to customer wallet',
    'Order 7 partial refund as store credit',
    'Order 7 refund',
    'Order 7 refund to customer wallet',
    'Order 7 refund as store credit',
    'Sales return',
    'Tax reversed (pro-rata)',
    'Shipping income reversed',
    'COD fee income reversed',
    'Input VAT — 7',
    'Paid — 7',
    'Expense — 7',
    'Variance contra-inventory',
    'Inventory out (deferred)',
    'COD remittance (7) paid to bank',
    'Courier fee (7)',
    'COD cash remitted by 7',
    'Remitted by 7, no open COD receivable to clear yet',
    'Owed to 7: its fees exceed what it collected in this statement',
  ])('leaves no English in %s', stored => {
    expect(show(stored)).not.toMatch(/[A-Za-z]/);
  });

  // Every "Order … refund/payment" template in the ledger files, however it is passed on.
  it('no order line template is left with English words', () => {
    const texts = [
      'packages/repo/src/do/ledger.ts',
      'packages/repo/src/do/returns.ts',
      'apps/api/src/services/accounting/posting/partial-return-posting.ts',
      'apps/api/src/services/accounting/posting/order-posting.ts',
    ].flatMap(file =>
      [
        ...readFileSync(join(root, file), 'utf8').matchAll(
          /`(Order \$\{[^}]+\} (?:partial refund|refund|payment|paid)[^`\n$]*)`/g
        ),
      ].map(m => m[1]!.replace(/\$\{[^}]+\}/g, '7'))
    );
    expect(texts.length).toBeGreaterThan(8);
    expect(texts.filter(text => /[A-Za-z]/.test(show(text)!))).toEqual([]);
  });

  it('leaves English, a manual entry and an unknown text as stored', () => {
    expect(lineMemoForLocale({ lineMemo: 'Shipping fee' }, 'en', t, 'order')).toBe('Shipping fee');
    expect(show('Shipping fee', 'manual')).toBe('Shipping fee');
    expect(show('something a person wrote')).toBe('something a person wrote');
    expect(lineMemoForLocale({ lineMemo: null }, 'ar', t, 'order')).toBeNull();
    expect(lineMemoForLocale({ lineMemo: 'x', lineMemoAr: 'إيجار' }, 'ar', t, 'order')).toBe(
      'إيجار'
    );
  });

  // The guard: a new line text written by the ledger needs its Arabic display.
  it('every line text written as a literal by the ledger has an Arabic display', () => {
    const files = [
      'packages/repo/src/do/ledger.ts',
      'packages/repo/src/do/returns.ts',
      'packages/repo/src/do/books-journals.ts',
      'packages/repo/src/do/stock-books.ts',
      'apps/api/src/services/accounting/account.service.ts',
      'apps/api/src/services/accounting/payout.service.ts',
      ...[
        'order-posting',
        'partial-return-posting',
        'po-receive-posting',
        'stock-adjustment-posting',
      ].map(f => `apps/api/src/services/accounting/posting/${f}.ts`),
    ];
    const missing: string[] = [];
    let seen = 0;
    for (const file of files) {
      const src = readFileSync(join(root, file), 'utf8');
      for (const m of src.matchAll(/lineMemo:\s*(?:'([^'\n]+)'|`([^`\n]+)`)/g)) {
        const text = (m[1] ?? m[2])!
          .replace('${adjustment.type}', 'damage')
          .replace('${ref}', ' (R1)')
          // a number fits every slot, the SKU count included
          .replace(/\$\{[^}]+\}/g, '7');
        seen++;
        if (show(text) === text) missing.push(`${file}: ${text}`);
      }
    }
    expect(seen).toBeGreaterThan(30);
    expect(missing).toEqual([]);
  });
});
