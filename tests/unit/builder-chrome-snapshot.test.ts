import { describe, expect, it } from 'vitest';
import { applyChromePatch, draftChromeSchema, snapshotChrome } from '@ebda/shared';

describe('snapshotChrome (what every publish records so a restore brings the footer back)', () => {
  const live = {
    navMenu: [{ label: 'Shop', href: '/products', extra: 1 }],
    footerLinks: {
      shop: [{ name: 'Products', href: '/products', enabled: true }],
      newsletterEnabled: false,
      bottomBar: { privacyEnabled: false },
    },
  };

  it('with no patch it records the live content, and always passes the strict schema', () => {
    const s = snapshotChrome(live, undefined);
    expect(draftChromeSchema.safeParse(s).success).toBe(true);
    expect(s.footerLinks?.shop).toEqual([{ name: 'Products', href: '/products', enabled: true }]);
    expect(s.footerLinks?.newsletterEnabled).toBe(false);
    expect(s.navMenu).toEqual([{ label: 'Shop', href: '/products' }]);
  });

  it('a column that is not set is recorded as [] so a restore clears a column added later', () => {
    const s = snapshotChrome(live, undefined);
    expect(s.footerLinks?.support).toEqual([]);
    const later = applyChromePatch(live, {
      footerLinks: { support: [{ name: 'Help', href: '/faq' }] },
    });
    const restored = applyChromePatch(later, s) as { footerLinks: { support: unknown[] } };
    expect(restored.footerLinks.support).toEqual([]);
  });

  it('records live + patch, drops unsafe or oversized rows, never throws on junk', () => {
    const s = snapshotChrome(
      { footerLinks: { shop: [{ name: 'x', href: 'javascript:alert(1)' }, 7, null] } },
      { footerLinks: { company: [{ name: 'About', href: '/about' }] } }
    );
    expect(s.footerLinks?.shop).toEqual([]);
    expect(s.footerLinks?.company).toHaveLength(1);
    expect(draftChromeSchema.safeParse(snapshotChrome('junk', undefined)).success).toBe(true);
  });
});
