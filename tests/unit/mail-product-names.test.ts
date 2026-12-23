/**
 * A mail or message names a product in the reader's language, with the other language when that one is empty. One picker
 * (`localizedName`) does it. Found live: the Arabic cart reminder showed the English name of a product that had an Arabic one.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  localizedName,
  PUSH_TEMPLATES,
  renderSmsTemplate,
  SMS_TEMPLATES,
  type NotificationData,
} from '@ebda/shared';
import { cartRecoveryTemplate } from '../../apps/api/src/services/email-templates/cart-recovery';
import { lowStockAlertTemplate } from '../../apps/api/src/services/email-templates/low-stock-alert';

const restock: NotificationData = {
  customerName: 'Mona',
  orderNumber: '',
  storeId: 's1',
  storeName: 'Nile',
  productName: 'Linen shirt',
  productNameAr: 'قميص كتان',
};

describe('localizedName', () => {
  it('takes the reader language, then the other one, never a blank', () => {
    expect(localizedName('Shirt', 'قميص', true)).toBe('قميص');
    expect(localizedName('Shirt', 'قميص', false)).toBe('Shirt');
    expect(localizedName('Shirt', '  ', true)).toBe('Shirt');
    expect(localizedName('Shirt', null, true)).toBe('Shirt');
    expect(localizedName('', 'قميص', false)).toBe('قميص');
    expect(localizedName(null, null, true)).toBe('');
  });
});

describe('messages name the product in their language', () => {
  it('back in stock, SMS and push', () => {
    expect(renderSmsTemplate(SMS_TEMPLATES.back_in_stock.ar, restock, 'ar')).toContain('قميص كتان');
    expect(renderSmsTemplate(SMS_TEMPLATES.back_in_stock.en, restock, 'en')).toContain(
      'Linen shirt'
    );
    expect(renderSmsTemplate(PUSH_TEMPLATES.back_in_stock.body.ar, restock, 'ar')).toContain(
      'قميص كتان'
    );
  });

  it('cart reminder mail', () => {
    const data = {
      storeName: 'Nile',
      items: [{ productName: 'Linen shirt', productNameAr: 'قميص كتان', price: 100, quantity: 1 }],
      total: 100,
      cartUrl: 'https://x.test/cart',
      unsubscribeUrl: 'https://x.test/u',
      consentScope: 'newsletter' as const,
    };
    expect(cartRecoveryTemplate.ar(data)).toContain('قميص كتان');
    expect(cartRecoveryTemplate.ar(data)).not.toContain('Linen shirt');
    expect(cartRecoveryTemplate.en(data)).toContain('Linen shirt');
  });

  it('low stock alert with an empty Arabic name is not a blank row', () => {
    const data = {
      storeName: 'Nile',
      adminUrl: 'https://x.test',
      items: [{ name: 'Linen shirt', nameAr: '', inventory: 1, lowStockThreshold: 2 }],
    };
    expect(lowStockAlertTemplate.ar(data as never)).toContain('<td>Linen shirt</td>');
  });
});

describe('the store and the shopper are named in the message language', () => {
  const data: NotificationData = { ...restock, storeName: 'Nile', storeNameAr: 'النيل' };

  it('Arabic SMS and push carry the Arabic store name', () => {
    for (const template of [SMS_TEMPLATES.back_in_stock.ar, PUSH_TEMPLATES.back_in_stock.body.ar]) {
      expect(renderSmsTemplate(template, data, 'ar')).toContain('في النيل');
    }
    expect(renderSmsTemplate(SMS_TEMPLATES.cart_abandoned_step1.ar, data, 'ar')).toContain('النيل');
    expect(renderSmsTemplate(SMS_TEMPLATES.back_in_stock.en, data, 'en')).toContain('at Nile');
  });

  it('a shopper with no name is greeted in the message language', () => {
    const unnamed = { ...data, customerName: '' };
    expect(renderSmsTemplate(SMS_TEMPLATES.back_in_stock.ar, unnamed, 'ar')).toContain(
      'أهلاً عميلنا العزيز،'
    );
    expect(renderSmsTemplate(SMS_TEMPLATES.back_in_stock.en, unnamed, 'en')).toContain(
      'Hi Valued Customer,'
    );
  });
});

describe('guard: nobody picks a size or option name by hand', () => {
  const root = join(__dirname, '../..');
  const byHand =
    /(?:variant(?:Name|Title)Ar|variant\.titleAr|\bv\.titleAr)\)?\s*(?:\?\?|\|\||:)\s*[A-Za-z_.]*(?:variant(?:Name|Title)\b|variant\.title\b|\bv\.title\b)/;
  // Fiscal documents print the size exactly as recorded (Ruling B0-41).
  const exempt = /fiscal|payment\.factory|refund-settlement|\.test\.|__tests__|node_modules/;
  const files = ['apps/web/src', 'apps/admin/src', 'apps/orders/src', 'apps/api/src'].flatMap(dir =>
    (readdirSync(join(root, dir), { recursive: true }) as string[])
      .filter(f => /\.tsx?$/.test(f))
      .map(f => `${dir}/${f}`)
      .filter(f => !exempt.test(f))
  );

  it('every screen and message goes through localizeVariantTitle / orderLineVariantTitle', () => {
    expect(files.length).toBeGreaterThan(500);
    expect(files.filter(f => byHand.test(readFileSync(join(root, f), 'utf8')))).toEqual([]);
  });

  it.each([
    'apps/api/src/services/abandoned-cart.service.ts',
    'apps/api/src/services/inventory.service.ts',
  ])('%s hands both store names to the message', file => {
    expect(readFileSync(join(root, file), 'utf8')).toContain('storeNameAr');
  });
});

describe('guard: a message never prints a product name without the picker', () => {
  const root = join(__dirname, '../..');
  const dir = join(root, 'apps/api/src/services/email-templates');
  const files = readdirSync(dir)
    .filter(f => f.endsWith('.ts'))
    .map(f => join(dir, f));

  it.each(files)('%s', file => {
    expect(readFileSync(file, 'utf8')).not.toMatch(
      /escapeHtml\(\s*(?:i|item|headline)\.(?:productName|productNameAr|nameAr|name)\b/
    );
  });

  it.each([
    'apps/api/src/services/abandoned-cart.service.ts',
    'apps/api/src/services/inventory.service.ts',
  ])('%s hands both names to the message', file => {
    const source = readFileSync(join(root, file), 'utf8');
    expect(source).toContain('productNameAr');
  });
});
