/** Register 3495: deleting a custom page is logged as `page.deleted`; the platform audit log shows a human label for it, not «Other action». */
import { describe, expect, it } from 'vitest';
import en from '../i18n/messages/en.json';
import ar from '../i18n/messages/ar.json';
import { auditActionLabel } from './audit-labels';

const lookup = (msgs: typeof en) => {
  const get = (key: string) =>
    key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], msgs.audit);
  return Object.assign((key: string) => String(get(key)), {
    has: (key: string) => get(key) != null,
  });
};

describe('audit label for a deleted page', () => {
  it('en: «Deleted a page»', () => {
    expect(auditActionLabel('page.deleted', lookup(en))).toBe('Deleted a page');
  });
  it('ar: «مسح صفحة»', () => {
    expect(auditActionLabel('page.deleted', lookup(ar as typeof en))).toBe('مسح صفحة');
  });
  it('an unknown key still reads as the generic label', () => {
    expect(auditActionLabel('zzz.unknown', lookup(en))).toBe(en.audit.actionOther);
  });
});
