/**
 * Words a new shop owner acts on. "Payment received" was the NAME OF A BUTTON, so an order that was still unpaid read as paid; the
 * select-all row said "N selected" before anything was selected. And the receipt view tells the screen that a picture was deleted
 * on purpose, so the screen gives the reason and does not ask for a picture that is gone.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../../apps/orders/src/i18n/messages';
import { toReceiptView } from '@api/services/payment-providers/instapay-receipt.service';

const ROOT = join(__dirname, '../..');
const ACTION = { en: 'Confirm the money arrived', ar: 'أكّد إن الفلوس وصلت' } as const;
const OLD = { en: /Payment received/, ar: /تم استلام المبلغ|استلمت المبلغ/ } as const;
/** Every text stored under this key, wherever it is nested. */
const textsAt = (node: unknown, key: string): string[] =>
  node && typeof node === 'object'
    ? Object.entries(node).flatMap(([k, v]) =>
        k === key && typeof v === 'string' ? [v] : textsAt(v, key)
      )
    : [];

describe.each(['en', 'ar'] as const)('the InstaPay action (%s)', lang => {
  const admin = JSON.parse(
    readFileSync(join(ROOT, `apps/admin/src/i18n/messages/${lang}.json`), 'utf8')
  );
  const help = readFileSync(join(ROOT, `apps/help/content/${lang}/instapay.mdx`), 'utf8');

  it('names what the owner does, the same in the orders app, the admin, the setup and settings texts and the help page', () => {
    expect(MESSAGES[lang].instapay.confirm).toBe(ACTION[lang]);
    expect(textsAt(admin, 'confirmInstapay')).toContain(ACTION[lang]);
    const setup = textsAt(admin, 'manualNote');
    const settings = textsAt(admin, 'infoBanner').filter(text => /InstaPay|إنستاباي/.test(text));
    expect([setup.length, settings.length]).toEqual([1, 1]);
    for (const text of [...setup, ...settings]) {
      expect(text).toContain(ACTION[lang]);
      expect(text).not.toMatch(OLD[lang]);
    }
    expect(help).toContain(`**${ACTION[lang]}**`);
  });

  it('the help page calls the buttons of the receipt panel and of the refund as they are called', () => {
    const { approve, refund } = admin.instapayReceipt.order;
    expect(help).toContain(`**${approve}**`);
    expect(help).toContain(`**${refund.button}**`);
    // the panel's button is the only place where the old words may stand
    expect(help.replace(`**${approve}**`, '')).not.toMatch(OLD[lang]);
  });

  it('select all says what it will select, not that it is selected', () => {
    const { selectAll, selected } = MESSAGES[lang].bulk;
    expect(selectAll).toContain('{count}');
    expect(selectAll).not.toBe(selected);
    const page = readFileSync(join(ROOT, 'apps/orders/src/app/orders/page.tsx'), 'utf8');
    expect(page).toMatch(
      /allSelectableChecked\s*\?\s*t\.bulk\.clearSelection\s*:\s*interpolate\(t\.bulk\.selectAll,/
    );
  });
});

describe('the receipt view', () => {
  const row = {
    id: 'r1',
    createdAt: new Date('2026-12-01T10:00:00Z'),
    imageDeletedAt: new Date('2026-12-02T10:00:00Z'),
  } as unknown as Parameters<typeof toReceiptView>[0];

  it('says when the picture was deleted, and null while it is there', () => {
    expect(toReceiptView(row).imageDeletedAt).toBe('2026-12-02T10:00:00.000Z');
    expect(toReceiptView({ ...row, imageDeletedAt: null }).imageDeletedAt).toBeNull();
  });
});
