import { describe, expect, it } from 'vitest';
import en from '../../../../../../i18n/messages/en.json';
import ar from '../../../../../../i18n/messages/ar.json';
import {
  ITEM_REASON_CODES,
  JOB_ERROR_CODES,
  NOTE_FLAGS,
  REQUEST_ERROR_CODES,
  codeKey,
} from './codes';

type Tree = { [k: string]: string | Tree };
const locales = { en: en as unknown as Tree, ar: ar as unknown as Tree };
const block = (m: Tree) => (m.bulk as Tree).shopifyImport as Tree;

function leaves(o: Tree, prefix = ''): string[] {
  return Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'string' ? [`${prefix}${k}`] : leaves(v, `${prefix}${k}.`)
  );
}
const get = (o: Tree, path: string) =>
  path
    .split('.')
    .reduce<string | Tree | undefined>((n, k) => (typeof n === 'object' ? n[k] : undefined), o);

describe('shopify import messages', () => {
  it('English and Arabic have exactly the same keys', () => {
    expect(leaves(block(locales.ar)).sort()).toEqual(leaves(block(locales.en)).sort());
  });

  it.each(Object.entries(locales))('%s: every known code has its own sentence', (_l, m) => {
    const b = block(m);
    for (const c of REQUEST_ERROR_CODES) expect(get(b, `errors.${c}`), `errors.${c}`).toBeTruthy();
    for (const c of JOB_ERROR_CODES)
      expect(get(b, `jobErrors.${c}`), `jobErrors.${c}`).toBeTruthy();
    for (const c of ITEM_REASON_CODES)
      expect(get(b, `details.reasons.${c}`), `reasons.${c}`).toBeTruthy();
    expect(NOTE_FLAGS.length).toBeGreaterThan(0);
  });

  it('no sentence is a bare code, and none mentions a provider or an internal word', () => {
    for (const [l, m] of Object.entries(locales)) {
      for (const path of leaves(block(m))) {
        const text = get(block(m), path) as string;
        expect(text, `${l} ${path}`).not.toMatch(/^[A-Z_]{4,}$/);
        expect(text, `${l} ${path}`).not.toMatch(/\b(stamp|cursor|Inngest|Workflow|D1|R2|API)\b/);
      }
    }
  });

  it('an unknown, dotted or internal code falls back to the generic sentence', () => {
    const t = { has: (k: string) => get(block(locales.en), k) !== undefined };
    expect(codeKey(t, 'errors', 'NOT_A_REAL_CODE')).toBe('errors.GENERIC');
    expect(codeKey(t, 'details.reasons', 'stamp:12:3:4.5.6')).toBe('details.reasons.GENERIC');
    expect(codeKey(t, 'errors', null)).toBe('errors.GENERIC');
    expect(codeKey(t, 'errors', 'SHOPIFY_NOT_FOUND')).toBe('errors.SHOPIFY_NOT_FOUND');
  });
});
