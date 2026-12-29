/**
 * 2026-12-29 (Ahmad: "the images on ebda store are cropped"): the phone hero used to take a fixed
 * ratio of its own — the look's portrait mock ratio, or the heroMobile standard — and a 16:9 banner
 * was cropped into it (Yupa lost ~58% of the width and the headline ran off the right edge). The
 * phone frame now follows the banner it shows.
 */
import { describe, expect, it } from 'vitest';
import { HERO_MOBILE_ASPECT, heroMobileAspect } from './hero-aspect';

describe('phone hero frame ratio', () => {
  it("follows the merchant's own banner shape", () => {
    expect(heroMobileAspect('16 / 9')).toBe('16 / 9');
    expect(heroMobileAspect('1920 / 700')).toBe('1920 / 700');
  });

  it('falls back to the heroMobile standard when no shape is picked', () => {
    expect(HERO_MOBILE_ASPECT).toBe('1200 / 900');
    expect(heroMobileAspect()).toBe(HERO_MOBILE_ASPECT);
    expect(heroMobileAspect(undefined)).toBe(HERO_MOBILE_ASPECT);
  });

  it('keeps the phone standard when a dedicated phone banner is uploaded', () => {
    // The desktop shape says nothing about an asset made for the phone.
    expect(heroMobileAspect('16 / 9', true)).toBe(HERO_MOBILE_ASPECT);
    expect(heroMobileAspect(undefined, true)).toBe(HERO_MOBILE_ASPECT);
  });
});
