import { describe, expect, it } from 'vitest';
import ar from '../messages/ar.json';
import en from '../messages/en.json';
import { PWA_APP_MANIFEST_DESCRIPTION } from '../pwa-manifest';

describe('the PWA manifest text kept out of the route bundle', () => {
  it('is exactly the catalogue entry pwa.appManifest.description, in both languages', () => {
    expect(PWA_APP_MANIFEST_DESCRIPTION.ar).toBe(ar.pwa.appManifest.description);
    expect(PWA_APP_MANIFEST_DESCRIPTION.en).toBe(en.pwa.appManifest.description);
  });

  it('is the only text under pwa.appManifest, so nothing else needs copying', () => {
    expect(Object.keys(ar.pwa.appManifest)).toEqual(['description']);
    expect(Object.keys(en.pwa.appManifest)).toEqual(['description']);
  });
});
