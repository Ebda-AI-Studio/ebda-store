import { readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SampleReviewsBadge } from './SampleReviewsBadge';

// Register row 3418: the review block of a DEMO store says «مثال توضيحي» / "Example"; a real store never shows it.
describe('SampleReviewsBadge', () => {
  it('a demo store labels its reviews, in Arabic and English', () => {
    expect(renderToStaticMarkup(<SampleReviewsBadge isDemo isRtl />)).toContain('مثال توضيحي');
    expect(renderToStaticMarkup(<SampleReviewsBadge isDemo isRtl={false} />)).toContain('Example');
  });
  it('a real store never shows the label', () => {
    expect(renderToStaticMarkup(<SampleReviewsBadge isDemo={false} isRtl />)).toBe('');
    expect(renderToStaticMarkup(<SampleReviewsBadge isDemo={false} isRtl={false} />)).toBe('');
  });
  it('the homepage renderer puts it inside the testimonials block, driven by store.isDemo only', () => {
    const src = readFileSync(path.join(__dirname, 'PageRenderer.tsx'), 'utf8');
    const block = src.slice(src.indexOf('data-section="testimonials"'));
    expect(block.slice(0, 900)).toContain('<SampleReviewsBadge isDemo={store.isDemo === true}');
  });
});
