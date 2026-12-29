import { IMAGE_STANDARDS } from '@ebda/shared';

const HERO_MOBILE = IMAGE_STANDARDS.heroMobile;

/** The shared phone-banner shape, as the CSS `aspect-ratio` value the hero frame consumes. */
// pq-allow(unused-export): test seam, imported by apps/web/src/templates/shared/hero-aspect.test.ts
export const HERO_MOBILE_ASPECT = `${HERO_MOBILE.width} / ${HERO_MOBILE.height}`;

/**
 * The phone frame's aspect ratio for a hero banner (2026-12-29, Ahmad: "the images are cropped").
 *
 * The phone frame used to take a fixed ratio of its own — the look's portrait mock ratio, or the
 * heroMobile standard — and the banner was cropped into it. A 16:9 upload in Yupa's 3:4 phone frame
 * lost ~58% of its width and ran the headline off the right edge.
 *
 * Now the phone frame follows the banner it actually renders:
 *   - the merchant's own banner shape (Page settings > Image shapes > Hero banner) when the phone
 *     shows the same upload as the desktop;
 *   - the heroMobile standard when a dedicated phone banner is uploaded, since that asset is made
 *     for the phone shape and the desktop shape says nothing about it.
 *
 * There is no height ceiling on the frame: a `max-height` shrank the height only, so the box
 * rendered wider than the ratio it was given and `object-cover` cut the photo again.
 */
export function heroMobileAspect(desktopAspect?: string, hasDedicatedMobileImage = false): string {
  if (hasDedicatedMobileImage) return HERO_MOBILE_ASPECT;
  return desktopAspect ?? HERO_MOBILE_ASPECT;
}
