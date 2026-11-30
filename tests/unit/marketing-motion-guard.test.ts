import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * MKT-1130-STORE-1: the scroll motion of the marketing site is scroll-driven CSS (IntersectionObserver fallback), uses only
 * opacity/transform, never starts the hero/LCP at opacity 0, is wrapped in prefers-reduced-motion: no-preference, and has no
 * per-letter animation or wheel hijack. Reads the shipped sources, so a regression fails here before any browser test.
 */
const SRC = path.resolve(__dirname, '../../apps/marketing/src');
const css = readFileSync(path.join(SRC, 'app/globals.css'), 'utf8');
const motion = readFileSync(path.join(SRC, 'components/Motion.tsx'), 'utf8');

/** The text of the first block that starts at `marker` (balanced braces). */
function block(src: string, marker: string): string {
  const i = src.indexOf(marker);
  expect(i, marker).toBeGreaterThan(-1);
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error('unbalanced ' + marker);
}

describe('scroll motion guard', () => {
  const reveal = block(css, '@keyframes rv-in');
  it('the reveal keyframes move opacity and transform only', () => {
    const props = [...reveal.matchAll(/([a-z-]+)\s*:/g)].map(m => m[1]);
    expect(props.every(p => ['opacity', 'transform'].includes(p))).toBe(true);
    expect(reveal).toMatch(/translateY\(24px\)/);
  });
  it('the scroll-driven rules sit inside prefers-reduced-motion: no-preference', () => {
    const wrap = block(
      css,
      '@media (prefers-reduced-motion: no-preference) {\n  @supports (animation-timeline'
    );
    expect(wrap).toContain('animation-timeline: view();');
    // the only other place that names the timeline is that @supports condition and the story rule inside the same wrap,
    // and the "Ebda AI at work" steps (.aiw), which sit in their own no-preference wrap (Ruling MKT-DESIGN-V2)
    const marker =
      '@media (prefers-reduced-motion: no-preference) {\n  @supports (animation-timeline: view())';
    const wraps: string[] = [];
    for (let i = css.indexOf(marker); i > -1; i = css.indexOf(marker, i + 1))
      wraps.push(block(css.slice(i), marker));
    expect(wraps.length).toBe(2);
    const n = (t: string) => t.split('animation-timeline: view();').length - 1;
    expect(n(css)).toBe(wraps.reduce((sum, w) => sum + n(w), 0));
  });
  it('the hero, the LCP, is never a reveal target and never starts hidden', () => {
    const rv = block(css, '[data-rv] {');
    expect(rv).not.toMatch(/hero/);
    const home = readFileSync(path.join(SRC, 'components/Home.tsx'), 'utf8');
    const hero = home.slice(home.indexOf('className="hero"'), home.indexOf('className="strip"'));
    expect(hero).not.toContain('data-rv');
  });
  it('no per-letter animation and no wheel hijack', () => {
    for (const f of ['components/Motion.tsx', 'components/Home.tsx', 'components/StudioHome.tsx']) {
      const t = readFileSync(path.join(SRC, f), 'utf8');
      expect(t, f).not.toMatch(/split\(\s*['"]{2}\s*\)|\.split\(\/\(\?:\)\/\)|letter-?by-?letter/i);
    }
    expect(motion).not.toMatch(/addEventListener\(\s*['"]wheel['"]/);
  });
  it('the story takes --p from the CSS scroll timeline where supported, JS only as the fallback', () => {
    expect(css).toMatch(/\.story\s*\{[^}]*animation:\s*story-p/);
    expect(motion).toMatch(/cssScrollTimeline\(\)/);
  });
});
