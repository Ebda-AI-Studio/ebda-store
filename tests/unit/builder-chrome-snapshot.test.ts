import { describe, expect, it } from 'vitest';
import {
  applyChromePatch,
  applyThemePatch,
  chromeLogoColumns,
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

  it('a column that is not set is recorded as null so a restore removes a column added later; an empty one stays []', () => {
    const s = snapshotChrome(live, undefined);
    expect(s.footerLinks?.support).toBeNull();
    const later = applyChromePatch(live, {
      footerLinks: { support: [{ name: 'Help', href: '/faq' }] },
    });
    const restored = applyChromePatch(later, s) as { footerLinks: Record<string, unknown> };
    expect('support' in restored.footerLinks).toBe(false);
    const emptyCol = snapshotChrome({ footerLinks: { support: [] } }, undefined);
    expect(emptyCol.footerLinks?.support).toEqual([]);
    expect(
      (applyChromePatch(later, emptyCol) as { footerLinks: Record<string, unknown> }).footerLinks
        .support
    ).toEqual([]);
  });

  it('records live + patch, never throws on junk; a column with a row the draft refuses is NOT recorded shortened', () => {
    const s = snapshotChrome(
      { footerLinks: { shop: [{ name: 'x', href: 'javascript:alert(1)' }, 7, null] } },
      { footerLinks: { company: [{ name: 'About', href: '/about' }] } }
    );
    expect(s.footerLinks?.shop).toBeUndefined(); // left out, so a restore keeps the live column
    expect(s.footerLinks?.company).toHaveLength(1);
    expect(isFullChromeSnapshot(s, {})).toBe(false);
    expect(draftChromeSchema.safeParse(s).success).toBe(true);
    expect(draftChromeSchema.safeParse(snapshotChrome('junk', undefined)).success).toBe(true);
  });
});

describe('snapshotChrome never records a shortened copy (found 2026-12-16 round 6)', () => {
  const links = (n: number, key: 'label' | 'name' = 'label') =>
    Array.from({ length: n }, (_, i) => ({ [key]: `L${i}`, href: `/p${i}` }));

  it('a menu of 15 (the classic editor has no cap) is left out, never cut to 12, and the snapshot is not "full"', () => {
    const live = { navMenu: links(15) };
    const s = snapshotChrome(live, undefined);
    expect(s.navMenu).toBeUndefined();
    expect(isFullChromeSnapshot(s, {})).toBe(false);
    expect(draftChromeSchema.safeParse(s).success).toBe(true);
    // a restore of that snapshot leaves the 15 links where they are
    const restored = applyChromePatch(live, s) as { navMenu: unknown[] };
    expect(restored.navMenu).toHaveLength(15);
  });
  it('12 menu links, 14 shop links and 8 utility links fit losslessly: full snapshot, all kept', () => {
    const live = {
      navMenu: links(12),
      footerLinks: { shop: links(14, 'name') },
      utilityBar: { enabled: true, links: links(8) },
    };
    const s = snapshotChrome(live, undefined);
    expect(s.navMenu).toHaveLength(12);
    expect(s.footerLinks?.shop).toHaveLength(14);
    expect(s.utilityBar?.links).toHaveLength(8);
    expect(isFullChromeSnapshot(s, {})).toBe(true);
    expect(draftChromeSchema.safeParse(s).success).toBe(true);
  });
  it('15 footer links in a column and 9 utility links are left out the same way', () => {
    const s = snapshotChrome(
      { footerLinks: { shop: links(15, 'name') }, utilityBar: { links: links(9) } },
      undefined
    );
    expect(s.footerLinks?.shop).toBeUndefined();
    expect(s.utilityBar?.links).toBeUndefined();
    expect(isFullChromeSnapshot(s, {})).toBe(false);
  });
  it('one part too long does not stop the others being recorded', () => {
    const s = snapshotChrome(
      { navMenu: links(15), footerLinks: { support: links(2, 'name') } },
      undefined
    );
    expect(s.navMenu).toBeUndefined();
    expect(s.footerLinks?.support).toHaveLength(2);
  });
  it('a store with nothing saved is still a full snapshot (null / empty), as before', () => {
    expect(isFullChromeSnapshot(snapshotChrome({}, undefined), {})).toBe(true);
  });
});

describe('"not set" is recorded and restored (review of store#1498)', () => {
  it('a store with no menu / utility bar records null, and restoring removes what a later version added', () => {
    const snap = snapshotChrome({}, undefined);
    expect(snap.navMenu).toBeNull();
    expect(snap.utilityBar).toEqual({ enabled: null, links: null });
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

  it('the newsletter switch unset is recorded as null (removed again), not as on', () => {
    expect(snapshotChrome({}, undefined).footerLinks?.newsletterEnabled).toBeNull();
    expect(
      snapshotChrome({ footerLinks: { newsletterEnabled: false } }, undefined).footerLinks
        ?.newsletterEnabled
    ).toBe(false);
  });

  it('a full snapshot is told apart from a bare patch', () => {
    expect(isFullChromeSnapshot(snapshotChrome({}, undefined), {})).toBe(true);
    expect(isFullChromeSnapshot({ footerLinks: { shop: [] } }, {})).toBe(false);
    expect(isFullChromeSnapshot(undefined, {})).toBe(false);
    // a revision written before absent values were recorded (no nulls, a partial bottom bar) is "not recorded", never full
    const old = snapshotChrome({}, undefined);
    expect(
      isFullChromeSnapshot(
        { ...old, footerLinks: { ...old.footerLinks, bottomBar: { copyrightOverride: '' } } },
        {}
      )
    ).toBe(false);
    expect(
      isFullChromeSnapshot({ ...old, footerLinks: { shop: [], support: [], company: [] } }, {})
    ).toBe(false);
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

/**
 * Round 7: publish -> publish -> restore through the REAL shared functions the service runs (snapshotChrome at publish,
 * applyChromePatch + chromeLogoColumns at publish and at restore), over a store that is a `{ settings, logo, logoAr }` record.
 */
describe('publish -> publish -> restore (the real snapshot path)', () => {
  type Store = { settings: Record<string, unknown>; logo: string; logoAr: string };
  const publish = (store: Store, chrome: Parameters<typeof snapshotChrome>[1]) => {
    // what publishDraft records (the snapshot of the store as it is once this publish is live) ...
    const snapshot = snapshotChrome(store.settings, chrome, store);
    // ... and what it applies
    const next: Store = {
      settings: applyChromePatch(store.settings, chrome) as Record<string, unknown>,
      logo: store.logo,
      logoAr: store.logoAr,
    };
    Object.assign(next, chromeLogoColumns(chrome));
    return { next, snapshot };
  };
  const restore = (store: Store, snapshot: ReturnType<typeof snapshotChrome>) => {
    const next: Store = {
      settings: applyChromePatch(store.settings, snapshot) as Record<string, unknown>,
      logo: store.logo,
      logoAr: store.logoAr,
    };
    Object.assign(next, chromeLogoColumns(snapshot));
    return next;
  };
  const empty: Store = { settings: {}, logo: '', logoAr: '' };
  const A = '/uploads/logo-a.png';
  const B = '/uploads/logo-b.png';

  it('logo A -> logo B -> restore v1: logo A is live again (and the Arabic logo too)', () => {
    const v1 = publish(empty, { logo: A, logoAr: '/uploads/ar-a.png' });
    const v2 = publish(v1.next, { logo: B, logoAr: '/uploads/ar-b.png' });
    expect(v2.next.logo).toBe(B);
    expect(isFullChromeSnapshot(v1.snapshot, v2.next)).toBe(true);
    const back = restore(v2.next, v1.snapshot);
    expect(back.logo).toBe(A);
    expect(back.logoAr).toBe('/uploads/ar-a.png');
  });

  it('a version that never touched the logo still records the live one, so a later logo is rolled back', () => {
    const live: Store = { settings: {}, logo: A, logoAr: '' };
    const v1 = publish(live, undefined); // this draft edited no chrome
    const v2 = publish(v1.next, { logo: B });
    expect(restore(v2.next, v1.snapshot).logo).toBe(A);
  });

  it('bottomBar: toggles and the copyright text come back, and a text added later is cleared', () => {
    const v0: Store = {
      settings: { footerLinks: { bottomBar: { privacyEnabled: false, termsEnabled: true } } },
      logo: '',
      logoAr: '',
    };
    const v1 = publish(v0, undefined);
    const v2 = publish(v1.next, {
      footerLinks: {
        bottomBar: {
          privacyEnabled: true,
          copyrightOverride: 'Later text',
          copyrightOverrideAr: 'نص',
        },
      },
    });
    expect((v2.next.settings.footerLinks as any).bottomBar.copyrightOverride).toBe('Later text');
    const bar = (restore(v2.next, v1.snapshot).settings.footerLinks as any).bottomBar;
    expect(bar.privacyEnabled).toBe(false);
    expect(bar.termsEnabled).toBe(true);
    // unset in v1 -> removed again (never written as '', which would hide the English fallback on the Arabic storefront)
    expect('copyrightOverride' in bar).toBe(false);
    expect('copyrightOverrideAr' in bar).toBe(false);
    expect(draftChromeSchema.safeParse(v1.snapshot).success).toBe(true);
  });

  it('a stored bottomBar with a null or over-long text is clamped, not refused', () => {
    const snap = snapshotChrome(
      {
        footerLinks: {
          bottomBar: {
            copyrightOverride: null,
            copyrightOverrideAr: 'x'.repeat(500),
            enabled: true,
          },
        },
      },
      undefined
    );
    expect(draftChromeSchema.safeParse(snap).success).toBe(true);
    expect(snap.footerLinks?.bottomBar?.copyrightOverrideAr).toHaveLength(200);
    expect(snap.footerLinks?.bottomBar?.enabled).toBe(true);
  });

  it('a logo a restore would refuse (a legacy / external URL) is left out, the links are still recorded, the snapshot is not full', () => {
    const media = (u: string) => u.startsWith('https://media.ebda.app/');
    const legacy = snapshotChrome(
      { footerLinks: { shop: [{ name: 'Products', href: '/products', enabled: true }] } },
      undefined,
      { logo: 'https://old-host.example.com/logo.png', logoAr: '' },
      media
    );
    expect(legacy.logo).toBeUndefined();
    expect(legacy.logoAr).toBeUndefined(); // no logo is simply not recorded (a restore never clears one)
    expect(legacy.footerLinks?.shop).toHaveLength(1);
    // the live store still has the legacy logo the snapshot could not hold -> not fully restorable
    expect(isFullChromeSnapshot(legacy, { logo: 'https://old-host.example.com/logo.png' })).toBe(
      false
    );
    expect(draftChromeSchema.safeParse(legacy).success).toBe(true);
    const ok = snapshotChrome({}, undefined, { logo: 'https://media.ebda.app/s/a.png' }, media);
    expect(ok.logo).toBe('https://media.ebda.app/s/a.png');
    // a store with no Arabic logo has nothing to leave behind; one that has one does
    expect(isFullChromeSnapshot(ok, {})).toBe(true);
    expect(isFullChromeSnapshot(ok, { logoAr: 'https://media.ebda.app/s/ar.png' })).toBe(false);
    // a draft logo that was accepted is recorded the same way
    expect(snapshotChrome({}, { logo: 'https://media.ebda.app/s/b.png' }, {}, media).logo).toBe(
      'https://media.ebda.app/s/b.png'
    );
  });

  it('a logo the draft cannot hold is left out and the snapshot is not "full"', () => {
    const snap = snapshotChrome({}, undefined, { logo: 'javascript:alert(1)', logoAr: '' });
    expect(snap.logo).toBeUndefined();
    expect(isFullChromeSnapshot(snap, { logo: 'javascript:alert(1)' })).toBe(false);
  });

  it('EVERY key the draft chrome can hold is covered by a snapshot of a fully populated store', () => {
    const live: Store = {
      settings: {
        navMenu: [{ label: 'Shop', href: '/products' }],
        footerLinks: {
          shop: [{ name: 'A', href: '/a', enabled: true }],
          support: [{ name: 'B', href: '/b', enabled: true }],
          company: [{ name: 'C', href: '/c', enabled: true }],
          newsletterEnabled: false,
          bottomBar: { enabled: true, privacyEnabled: true },
        },
        utilityBar: { enabled: true, links: [{ label: 'U', href: '/u', enabled: true }] },
      },
      logo: A,
      logoAr: B,
    };
    const snap = snapshotChrome(live.settings, undefined, live);
    const top = Object.keys(draftChromeSchema.shape).sort();
    expect(Object.keys(snap).sort()).toEqual(top);
    const footerKeys = Object.keys(
      (draftChromeSchema.shape.footerLinks as any).unwrap().shape
    ).sort();
    expect(Object.keys(snap.footerLinks ?? {}).sort()).toEqual(footerKeys);
    expect(isFullChromeSnapshot(snap, live)).toBe(true);
    // and a restore of it puts every one back
    const changed = publish(live, {
      logo: B,
      navMenu: [{ label: 'X', href: '/x' }],
      footerLinks: {
        shop: [{ name: 'Z', href: '/z' }],
        newsletterEnabled: true,
        bottomBar: { enabled: false },
      },
      utilityBar: { enabled: false, links: [{ label: 'V', href: '/v' }] },
    }).next;
    const back = restore(changed, snap);
    expect(back.logo).toBe(A);
    expect(back.settings).toMatchObject({
      navMenu: [{ label: 'Shop', href: '/products' }],
      footerLinks: { newsletterEnabled: false, bottomBar: { enabled: true, privacyEnabled: true } },
      utilityBar: { enabled: true },
    });
    expect((back.settings.footerLinks as any).shop[0].name).toBe('A');
  });
});
