import { describe, expect, it } from 'vitest';
import { COPY } from '../../apps/marketing/src/lib/content';

// Row 3274 (book audit sites C5 step 1): a preview label must say that the WORDS (names, orders, reviews) are samples too, not only the
// pictures. «صور توضيحية» (illustrative images) covered the images only.
describe('the sample labels on the marketing site cover the words as well as the pictures', () => {
  it('the 3D preview badge and the phone label say "examples", not only "images"', () => {
    expect(COPY.ar.model3d.badge).toContain('أمثلة');
    expect(COPY.ar.model3d.badge).not.toBe('صور توضيحية');
    expect(COPY.ar.model3d.badge).toContain('صور');
    // the phone label next to the order notices says in so many words that the orders are not real
    expect(COPY.ar.storyplay?.phoneLabel ?? JSON.stringify(COPY.ar)).toContain('مش طلبات حقيقية');
  });
  it('the template preview lead says the photos, names and reviews are examples', () => {
    expect(COPY.ar.looks.lead).toContain('الصور والأسماء والتقييمات اللي جواها أمثلة');
  });
});
