/**
 * Demo-image encode quality floor (2026-11-30 report: demo photos on media.ebda.app looked over-compressed).
 * The five demo encoders started at cwebp -q 72 and fell back to -q 56. Photo bytes are small because the
 * sources are flat studio backgrounds, but the encoder must never start below q82 (first attempt) nor fall
 * under q64 (last resort). Raising the byte budget fallback is fine; lowering these floors is not.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const scripts = path.resolve(__dirname, '../../scripts');
const FIRST_Q_MIN = 82;
const LAST_Q_MIN = 64;

describe.each(['qamar', 'souq', 'jasmine', 'lamma', 'dahab'])('%s-demo/encode.sh', t => {
  const src = readFileSync(path.join(scripts, `${t}-demo`, 'encode.sh'), 'utf8');
  const qs = [
    ...[...src.matchAll(/for q in ([\d ]+);/g)].flatMap(m => m[1].trim().split(/\s+/).map(Number)),
    ...[...src.matchAll(/cwebp -quiet -q (\d+) /g)].map(m => Number(m[1])),
  ];
  it('first attempt is >= q82 and no attempt is below q64', () => {
    expect(qs.length).toBeGreaterThan(0);
    expect(Math.max(...qs)).toBeGreaterThanOrEqual(FIRST_Q_MIN);
    expect(Math.min(...qs)).toBeGreaterThanOrEqual(LAST_Q_MIN);
  });
});

describe('hero-hires/encode.sh', () => {
  const src = readFileSync(path.join(scripts, 'hero-hires', 'encode.sh'), 'utf8');
  it('starts at q82 with sharp_yuv and never below q70', () => {
    const m = /for q in ([\d ]+);/.exec(src);
    const qs = m![1].trim().split(/\s+/).map(Number);
    expect(qs[0]).toBeGreaterThanOrEqual(82);
    expect(Math.min(...qs)).toBeGreaterThanOrEqual(70);
    expect(src).toContain('-sharp_yuv');
  });
});

// Ruling DEMO-REGEN-1 (size budgets): product photos stay <= 1200 px on the long edge and 140 KB; the 2048 px hero stills
// (hero-hires/encode.sh, 400 KB budget, above the 300 KB default the ruling allows) are never tightened below that.
describe.each(['qamar', 'souq', 'jasmine', 'lamma', 'dahab'])('%s-demo/encode.sh budgets', t => {
  const src = readFileSync(path.join(scripts, `${t}-demo`, 'encode.sh'), 'utf8');
  it('pins the 1200 px cap and the 140 KB product budget', () => {
    expect(src).toMatch(/-gt 1200/);
    expect(src).toMatch(/sips -Z 1200/);
    expect(src).toMatch(/max=\$\(\(140 \* 1024\)\)/);
  });
});
describe('hero-hires budgets', () => {
  const src = readFileSync(path.join(scripts, 'hero-hires', 'encode.sh'), 'utf8');
  it('keeps the 2048 px stills within a budget of at least 300 KB', () => {
    const kb = Number(/-le \$\(\((\d+) \* 1024\)\)/.exec(src)?.[1]);
    expect(kb).toBeGreaterThanOrEqual(300);
    expect(readFileSync(path.join(scripts, 'hero-hires', 'hires.py'), 'utf8')).toMatch(/2048/);
  });
});
