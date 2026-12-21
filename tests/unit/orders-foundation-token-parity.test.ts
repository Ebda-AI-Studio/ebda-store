/**
 * Row 831 (subdomains audit 11-30): apps/orders hand-copies its palette as HSL triplets instead of consuming ebda-foundation tokens.
 * A full switch is a visual change (needs Ahmad's look), so this is the parity RATCHET until then: the brand colours must equal the
 * foundation's, and the roles that still drift are listed; the list may only shrink (fixing one means deleting it here).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROLES, TOKENS } from '../../packages/shared/src/foundation/tokens';

const css = readFileSync(resolve(__dirname, '../../apps/orders/src/app/globals.css'), 'utf8');

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => v / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s * 100, l * 100];
}
const block = (sel: string) => css.match(new RegExp(`${sel} \\{([^}]*)\\}`))![1]!;
const triplet = (b: string, name: string): number[] =>
  b
    .match(new RegExp(`--${name}:\\s*([\\d.]+) ([\\d.]+)% ([\\d.]+)%`))!
    .slice(1)
    .map(Number);
const near = (a: number[], b: number[]) =>
  Math.abs(a[0]! - b[0]!) < 1.5 && Math.abs(a[1]! - b[1]!) < 1.5 && Math.abs(a[2]! - b[2]!) < 1.5;

describe('apps/orders palette vs ebda-foundation (row 831 ratchet)', () => {
  it.each([':root', '\\.dark'])('%s: primary and ring are the foundation gold', sel => {
    const b = block(sel);
    const gold = hexToHsl(TOKENS.gold);
    expect(near(triplet(b, 'primary'), gold)).toBe(true);
    expect(near(triplet(b, 'ring'), gold)).toBe(true);
  });
  it('the roles that still drift from the foundation are exactly the known list (shrink only)', () => {
    const light = block(':root');
    const checks: Record<string, [string, string]> = {
      background: ['background', ROLES.cream.ground],
      foreground: ['foreground', ROLES.cream.ink],
      border: ['border', ROLES.cream.line],
      'muted-foreground': ['muted-foreground', ROLES.cream.muted],
    };
    const drifting = Object.entries(checks)
      .filter(([, [name, hex]]) => !near(triplet(light, name), hexToHsl(hex)))
      .map(([k]) => k)
      .sort();
    expect(drifting).toEqual(['background', 'border', 'foreground', 'muted-foreground']);
  });
});
