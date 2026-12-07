import { describe, expect, it } from 'vitest';
import { htmlToText } from '../../apps/api/src/lib/shopify/html-text';

// The source URL is merchant-supplied, so any site can answer with hostile HTML up to the 500,000 character read cap. Each shape
// below made a lazy regex rescan to the end of the input once per opening token (quadratic). All must finish in milliseconds.
const CAP = 500_000;
const fill = (unit: string) => unit.repeat(Math.floor(CAP / unit.length));

describe('htmlToText on hostile input (linear time)', () => {
  it.each([
    ['unclosed <script>', fill('<script>')],
    ['unclosed <style>', fill('<style>x')],
    ['unclosed <!--', fill('<!--')],
    ['< without >', fill('<a ')],
    ['bare <', fill('<')],
    ['entity starts', fill('&a')],
    ['numeric entity starts', fill('&#1')],
    ['spaces and newlines', fill(' \n \t')],
    ['alternating', fill('<script><!--<b ')],
    ['many tiny tags', fill('<b>')],
  ])('%s', (_name, input) => {
    expect(input.length).toBeLessThanOrEqual(CAP);
    const t0 = performance.now();
    const out = htmlToText(input);
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(250);
    expect(out.length).toBeLessThanOrEqual(20_000);
  });

  it('keeps the visible text before an unclosed script/comment and drops the rest', () => {
    expect(htmlToText('Hello <script>alert(1)')).toBe('Hello');
    expect(htmlToText('Hello <!-- never closed')).toBe('Hello');
  });
});
