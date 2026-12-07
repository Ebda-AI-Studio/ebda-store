/**
 * What the home hero shows. Today: type only (COMPANY-HERO-NO-DRAWING-1: no drawing, no generated picture; the demo store shows once, in the Ebda Store section). When the film is ready, put its files in public/hero/ and set
 *   HERO_MEDIA = { kind: 'film', poster: '/hero/shutter.webp', src: '/hero/shutter.mp4', width: 1920, height: 1080 }
 * and nothing else changes: the headline moves onto the film's dark right half, with a quiet dark area behind the text.
 * The film is silent and plays once. Reduced motion shows the poster only; a pause button is there because it runs longer than 5 seconds (WCAG 2.2.2).
 */
export type HeroMedia =
  | { kind: 'none' }
  | { kind: 'film'; poster: string; src: string; width: number; height: number };

export const HERO_MEDIA: HeroMedia = { kind: 'none' };

export function filmHtml(
  m: Extract<HeroMedia, { kind: 'film' }>,
  label: { pause: string; play: string }
): string {
  return `<div class="film"><img src="${m.poster}" width="${m.width}" height="${m.height}" alt="" fetchpriority="high"><video muted playsinline autoplay preload="metadata" poster="${m.poster}" width="${m.width}" height="${m.height}" aria-hidden="true" tabindex="-1"><source src="${m.src}" type="video/mp4" media="(prefers-reduced-motion: no-preference)"></video><button type="button" class="film-btn" hidden data-pause="${label.pause}" data-play="${label.play}">${label.pause}</button></div>`;
}
