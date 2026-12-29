/**
 * 2026-12-29 (Ahmad: "the images on ebda store are cropped"): the image-led look's phone gallery
 * was 4:5 with a 52svh height ceiling. The ceiling shrank the height only, so the frame rendered
 * WIDER than its ratio (390x439, about 8:9, on a 390px phone) and `object-cover` cut ~16% off the
 * top and bottom of every 3:4 product photo. The frame now carries one ratio at every width.
 *
 * The frame classes are inline in the component (the PDP has no render harness for the airy
 * branch), so this guards the source the way premium-defaults.test.tsx guards the card paths.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = readFileSync(new URL('./ProductDetailClient.tsx', import.meta.url), 'utf8');
const airyFrame = src.slice(
  src.indexOf('const galleryFrameClass'),
  src.indexOf('const pdpNameZone')
);

describe('airy phone gallery frame', () => {
  it('has no height ceiling that would break its ratio', () => {
    expect(airyFrame).not.toMatch(/max-h-\[52svh\]/);
  });

  it('takes the gallery aspect the merchant picked, 3:4 by default', () => {
    expect(airyFrame).toContain('${pdpAspectClass}');
  });

  it('keeps the edge-to-edge phone treatment the look asked for', () => {
    expect(airyFrame).toContain('-mx-4 w-[calc(100%+2rem)]');
    expect(airyFrame).toContain('overflow-hidden');
  });
});
