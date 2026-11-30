import { afterEach, describe, expect, it } from 'vitest';
import { storefrontOrigin } from '../../packages/shared/src/hosts/storefront-origin';
import {
  getBuilderPreviewOrigin,
  getStoreHref,
  getStorePublicHost,
  storeHostSuffix,
} from '../../apps/admin/src/lib/store-url';
import { buildPlatformBody } from '../../apps/web/src/app/llms.txt/route';

/**
 * Ruling DOMAINS-1130-B, flag matrix for every GENERATED store link: flag off = the current host (`<slug>.ebda.app`) and nothing about
 * myebda.com; flag on = `<slug>.myebda.com`. A verified custom domain wins in both states. Emails, SMS/WA links, feeds, QR and the
 * dashboard all build through `storefrontOrigin` / `storeHost` (one source: BRAND.hosts.storeZone).
 */
const setZone = (on: boolean) => {
  if (on) process.env.EBDA_STORE_ZONE_ENABLED = 'true';
  else delete process.env.EBDA_STORE_ZONE_ENABLED;
};
afterEach(() => setZone(false));

describe.each([
  [false, 'ebda.app'],
  [true, 'myebda.com'],
] as const)('flag %s: generated links use %s', (on, zone) => {
  it('storefront origin, admin store links, preview frame and the dashboard suffix', () => {
    setZone(on);
    expect(storefrontOrigin({ slug: 'amelia' })).toBe(`https://amelia.${zone}`);
    expect(storefrontOrigin({ slug: 'amelia', domain: 'Shop.Example.com' })).toBe(
      'https://shop.example.com'
    );
    expect(getStoreHref({ slug: 'amelia' })).toBe(`https://amelia.${zone}`);
    expect(getStorePublicHost({ slug: 'amelia' })).toBe(`amelia.${zone}`);
    expect(getBuilderPreviewOrigin({ slug: 'amelia' })).toBe(`https://amelia.${zone}`);
    expect(storeHostSuffix()).toBe(`.${zone}`);
  });
  it('llms.txt (the platform body) names only the canonical suffix', () => {
    setZone(on);
    const body = buildPlatformBody([{ slug: 'amelia', name: 'Amelia', description: 'x' } as never]);
    expect(body).toContain(`https://amelia.${zone}`);
    expect(body).toContain(`<slug>.${zone}`);
    expect(body).not.toContain('ebda.store');
    if (!on) expect(body).not.toContain('myebda.com');
  });
});

describe.each([false, true])(
  'flag %s: a store whose slug is reserved on the zone keeps the legacy host everywhere',
  on => {
    it('storefront origin, admin links and the preview frame never name a host the zone refuses', () => {
      setZone(on);
      expect(storefrontOrigin({ slug: 'shop' })).toBe('https://shop.ebda.app');
      expect(getStoreHref({ slug: 'shop' })).toBe('https://shop.ebda.app');
      expect(getStorePublicHost({ slug: 'shop' })).toBe('shop.ebda.app');
      expect(getBuilderPreviewOrigin({ slug: 'shop' })).toBe('https://shop.ebda.app');
      const body = buildPlatformBody([{ slug: 'shop', name: 'Shop', description: 'x' } as never]);
      expect(body).toContain('https://shop.ebda.app');
      expect(body).not.toContain('https://shop.myebda.com');
    });
  }
);
