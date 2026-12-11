import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Ruling A11Y-WINS-1: the AA contrast values of the dimmed story steps survive the scroll-glide change, and every
// pinning / scrubbing / dimming rule sits behind the scripting + no-preference media gate (reduced motion = static story).
const css = readFileSync(
  path.resolve(__dirname, '../../apps/marketing/src/app/globals.css'),
  'utf8'
);
const globals = css;
const story = readFileSync(
  path.resolve(__dirname, '../../apps/marketing/src/app/story.css'),
  'utf8'
);
const GATE = '@media (scripting: enabled) and (prefers-reduced-motion: no-preference) {';

describe('story steps: accessibility wins over the glide (A11Y-WINS-1)', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, b] = c.map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi! + 0.05) / (lo! + 0.05);
  };
  const mix = (fg: string, bg: string, a: number) =>
    '#' +
    [1, 3, 5]
      .map(i => {
        const f = parseInt(fg.slice(i, i + 2), 16);
        const g = parseInt(bg.slice(i, i + 2), 16);
        return Math.round(f * a + g * (1 - a))
          .toString(16)
          .padStart(2, '0');
      })
      .join('');
  const token = (n: string) => new RegExp(`--${n}:\\s*(#[0-9a-fA-F]{6})`).exec(globals)![1]!;
  const MOTION = '@media (scripting: enabled) and (prefers-reduced-motion: no-preference) {';

  it('dimmed steps keep AA contrast (4.5:1) on every ground the story sits on, in both languages', () => {
    const rule =
      /\.story-steps li:not\(\[data-at='now'\]\) button > span\s*\{\s*color: var\(--fg\);\s*opacity:\s*([0-9.]+);/.exec(
        story
      );
    expect(rule, 'the dimmed-step rule').not.toBeNull();
    const opacity = Number(rule![1]);
    for (const ground of ['canvas', 'panel', 'raise']) {
      const shown = mix(token('fg'), token(ground), opacity);
      expect(ratio(shown, token(ground)), `${ground} at ${opacity}`).toBeGreaterThanOrEqual(4.5);
    }
    // colour and opacity do not depend on the language, so Arabic and English read the same
    expect(story).not.toMatch(/html\[lang=['"]?(ar|en)['"]?\]\s+\.story-steps/);
  });

  it('only the playing story dims steps; reduced motion and no-JS show every step in full ink', () => {
    const [outside, ...gatedChunks] = story.split(MOTION);
    expect(gatedChunks.length).toBeGreaterThan(0);
    expect(outside).not.toMatch(/opacity:\s*0\.\d+/);
    const gatedDim = gatedChunks.map(c => c.slice(0, c.indexOf('\n}\n'))).join('');
    expect(gatedDim).toMatch(/\[data-at='now'\]\)\s*button > span\s*\{[^}]*opacity:\s*0\.62/);
    // nothing in the reduced-motion block (the story's own @media) dims text
    const rm = story.split('@media (prefers-reduced-motion: no-preference) {')[1] ?? '';
    expect(rm).not.toMatch(/story-steps[^{]*\{[^}]*opacity:\s*0\./);
  });

  it('the pinned height and sticky stage only apply under the motion gate', () => {
    const outside = css
      .split(GATE)
      .map((chunk, i) => (i === 0 ? chunk : chunk.replace(/^[\s\S]*?\n}\n/, '')));
    expect(outside.join('')).not.toMatch(/\.story\s*\{[^}]*height:\s*400vh/);
    expect(css).not.toMatch(/\.story\[data-live\]/);
  });
});
