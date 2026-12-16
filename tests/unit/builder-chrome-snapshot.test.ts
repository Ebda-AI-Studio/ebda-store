import { describe, expect, it } from 'vitest';
import {
  applyChromePatch,
  applyThemePatch,
  draftChromeSchema,
  isFullChromeSnapshot,
  isFullThemeSnapshot,
  snapshotChrome,
  snapshotEditableTheme,
} from '@ebda/shared';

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

describe('"not set" is recorded and restored (review of store#1498)', () => {
  it('a store with no menu / utility bar records null, and restoring removes what a later version added', () => {
    const snap = snapshotChrome({}, undefined);
    expect(snap.navMenu).toBeNull();
    expect(snap.utilityBar).toBeNull();
    expect(draftChromeSchema.safeParse(snap).success).toBe(true);
    const later = applyChromePatch(
      {},
      { navMenu: [{ label: 'Shop', href: '/p' }], utilityBar: { enabled: true, links: [] } }
    ) as Record<string, unknown>;
    expect(later.navMenu).toBeDefined();
    const restored = applyChromePatch(later, snap);
    expect(restored.navMenu).toBeUndefined();
    expect(restored.utilityBar).toBeUndefined();
  });

  it('the newsletter switch unset is recorded as on', () => {
    expect(snapshotChrome({}, undefined).footerLinks?.newsletterEnabled).toBe(true);
    expect(
      snapshotChrome({ footerLinks: { newsletterEnabled: false } }, undefined).footerLinks
        ?.newsletterEnabled
    ).toBe(false);
  });

  it('a full snapshot is told apart from a bare patch', () => {
    expect(isFullChromeSnapshot(snapshotChrome({}, undefined))).toBe(true);
    expect(isFullChromeSnapshot({ footerLinks: { shop: [] } })).toBe(false);
    expect(isFullChromeSnapshot(undefined)).toBe(false);
  });
});

describe('snapshotEditableTheme records unset keys as null', () => {
  it('a colour a later version set is cleared by restoring a snapshot taken when it was unset', () => {
    const snap = snapshotEditableTheme({}, {});
    expect(isFullThemeSnapshot(snap)).toBe(true);
    expect(Object.values(snap).every(v => v === null)).toBe(true);
    const later = applyThemePatch({}, { showNewBadge: true });
    expect((later as Record<string, unknown>).showNewBadge).toBe(true);
    expect((applyThemePatch(later, snap) as Record<string, unknown>).showNewBadge).toBeUndefined();
    expect(isFullThemeSnapshot({ showNewBadge: true })).toBe(false);
  });
});
