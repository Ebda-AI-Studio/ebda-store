/**
 * The admin half of the product "an emptied text field must clear" defect.
 *
 * A merchant emptied a product's English description and saved. `updatedAt`
 * moved, so the write landed — but the 226-character description survived,
 * because the edit page built its body with `formData.description ||
 * undefined` and `undefined` is dropped by JSON.stringify. The API then read
 * the missing key as "leave alone".
 *
 * The edit payload must send `null` for an emptied field; the create payload
 * must keep sending `undefined` (there is nothing to clear on a create).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  parentStockField,
  productTextFields,
  type ProductTextFieldsForm,
} from '../product-payload';

const FIELDS = [
  'nameAr',
  'description',
  'descriptionAr',
  'sku',
  'badgeLabel',
  'badgeLabelAr',
  'searchTerms',
] as const;

function form(overrides: Partial<ProductTextFieldsForm> = {}): ProductTextFieldsForm {
  return {
    nameAr: '',
    description: '',
    descriptionAr: '',
    sku: '',
    badgeLabel: '',
    badgeLabelAr: '',
    searchTerms: '',
    ...overrides,
  };
}

describe('productTextFields — edit form (update)', () => {
  it('sends null for an emptied description (the reported bug)', () => {
    const payload = productTextFields(form({ description: '' }), 'update');
    expect(payload.description).toBeNull();
  });

  it.each(FIELDS)('sends null for an emptied %s', field => {
    expect(productTextFields(form(), 'update')[field]).toBeNull();
  });

  it('puts every emptied field on the wire as null', () => {
    expect(JSON.parse(JSON.stringify(productTextFields(form(), 'update')))).toEqual({
      nameAr: null,
      description: null,
      descriptionAr: null,
      sku: null,
      badgeLabel: null,
      badgeLabelAr: null,
      searchTerms: null,
    });
  });

  it('passes filled fields through untouched — a normal save is unchanged', () => {
    const payload = productTextFields(
      form({
        nameAr: 'زبدة البيكان',
        description: 'A long English description.',
        descriptionAr: 'وصف عربي',
        sku: 'PB-001',
        badgeLabel: 'Offer',
        badgeLabelAr: 'عرض',
        searchTerms: 'كوتشي, 3abaya',
      }),
      'update'
    );
    expect(payload).toEqual({
      nameAr: 'زبدة البيكان',
      description: 'A long English description.',
      descriptionAr: 'وصف عربي',
      sku: 'PB-001',
      badgeLabel: 'Offer',
      badgeLabelAr: 'عرض',
      searchTerms: 'كوتشي, 3abaya',
    });
  });

  it('clears only the emptied field, leaving its siblings alone', () => {
    const payload = productTextFields(
      form({ nameAr: 'زبدة البيكان', description: '', sku: 'PB-001' }),
      'update'
    );
    expect(payload.description).toBeNull();
    expect(payload.nameAr).toBe('زبدة البيكان');
    expect(payload.sku).toBe('PB-001');
  });

  it('never emits `name` — it is required and must not become nullable', () => {
    expect(Object.keys(productTextFields(form(), 'update')).sort()).toEqual(
      [
        'badgeLabel',
        'badgeLabelAr',
        'description',
        'descriptionAr',
        'nameAr',
        'searchTerms',
        'sku',
      ].sort()
    );
  });
});

describe('productTextFields — new-product form (create)', () => {
  it.each(FIELDS)('sends undefined for an empty %s so the key is omitted', field => {
    expect(productTextFields(form(), 'create')[field]).toBeUndefined();
  });

  it('drops every empty field from the JSON body', () => {
    expect(JSON.parse(JSON.stringify(productTextFields(form(), 'create')))).toEqual({});
  });

  it('passes filled fields through untouched', () => {
    const payload = productTextFields(form({ description: 'Hello', sku: 'PB-002' }), 'create');
    expect(payload.description).toBe('Hello');
    expect(payload.sku).toBe('PB-002');
  });
});

/**
 * The badge label is the newest member of the clearable set, and the one a
 * merchant is most likely to REMOVE — a seasonal "عرض" that has to come off
 * the card when the promotion ends. If an emptied badge sent `undefined` the
 * chip would stay on the storefront forever with no way to take it down,
 * which is the original clear-on-empty defect with a fresh field name.
 */
describe('productTextFields — the card badge', () => {
  it('sends null for an emptied English badge so the chip comes off the card', () => {
    expect(productTextFields(form({ badgeLabel: '' }), 'update').badgeLabel).toBeNull();
  });

  it('sends null for an emptied Arabic badge', () => {
    expect(productTextFields(form({ badgeLabelAr: '' }), 'update').badgeLabelAr).toBeNull();
  });

  it('treats a whitespace-only badge as a clear, not a two-space label', () => {
    // Unlike its siblings this field is trimmed at the call site: a coloured
    // pill containing nothing but spaces is never what the merchant meant.
    const payload = productTextFields(form({ badgeLabel: '   ', badgeLabelAr: '\t ' }), 'update');
    expect(payload.badgeLabel).toBeNull();
    expect(payload.badgeLabelAr).toBeNull();
  });

  it('trims a padded badge rather than rejecting or storing the padding', () => {
    const payload = productTextFields(form({ badgeLabel: '  Offer  ' }), 'update');
    expect(payload.badgeLabel).toBe('Offer');
  });

  it('clears the English badge while keeping the Arabic one', () => {
    const payload = productTextFields(form({ badgeLabel: '', badgeLabelAr: 'عرض' }), 'update');
    expect(payload.badgeLabel).toBeNull();
    expect(payload.badgeLabelAr).toBe('عرض');
  });

  it('omits both on the create form — there is nothing to clear on a new product', () => {
    const payload = productTextFields(form(), 'create');
    expect(payload.badgeLabel).toBeUndefined();
    expect(payload.badgeLabelAr).toBeUndefined();
    expect(JSON.parse(JSON.stringify(payload))).toEqual({});
  });

  it('sends a badge typed on the create form', () => {
    const payload = productTextFields(form({ badgeLabel: ' Offer ' }), 'create');
    expect(payload.badgeLabel).toBe('Offer');
  });
});

describe('searchTerms on the edit page', () => {
  it('emptied or whitespace-only field serialises as an explicit null (clears the column)', () => {
    for (const searchTerms of ['', '   ']) {
      const body = JSON.parse(JSON.stringify(productTextFields(form({ searchTerms }), 'update')));
      expect(body).toHaveProperty('searchTerms', null);
    }
  });

  it('the edit page builds its PUT body through productTextFields(formData, "update")', () => {
    const src = readFileSync(
      resolve(__dirname, '../../app/stores/[id]/products/[productId]/edit/page.tsx'),
      'utf8'
    );
    expect(src).toContain("...productTextFields(formData, 'update')");
    expect(src).toMatch(/searchTerms: p\.searchTerms \|\| ''/);
  });
});

describe('parentStockField: the parent stock of a product update', () => {
  it('a product WITH sizes never sends the parent stock, even when the typed quantity changed', () => {
    expect(parentStockField(true, '99', 10)).toEqual({ invalid: false, fields: {} });
  });
  it('a product without sizes sends a changed stock with the number the merchant saw', () => {
    expect(parentStockField(false, '15', 10)).toEqual({
      invalid: false,
      fields: { inventory: 15, expectedInventory: 10 },
    });
  });
  it('an untouched stock is not sent', () => {
    expect(parentStockField(false, '10', 10)).toEqual({ invalid: false, fields: {} });
  });
  it('a typed value that is not a number is refused, not saved over', () => {
    expect(parentStockField(false, 'abc', 10)).toEqual({ invalid: true });
  });
  it('the edit page takes hasSizes from the sizes as they are now and names the problem', () => {
    const page = readFileSync(
      resolve(__dirname, '../../app/stores/[id]/products/[productId]/edit/page.tsx'),
      'utf8'
    );
    expect(page).toContain('const hasSizes = !!sizesSummary;');
    expect(page).toContain('parentStockField(hasSizes, formData.inventory, seenInventory)');
    expect(page).toContain("tFields('quantityInvalid')");
  });
});
