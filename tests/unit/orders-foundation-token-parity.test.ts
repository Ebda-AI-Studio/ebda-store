/**
 * Row 831 (subdomains audit 11-30): apps/orders hand-copies its palette as HSL triplets instead of consuming ebda-foundation tokens.
 * The orders palette is Tailwind HSL triplets (opacity modifiers need them), so it cannot read the foundation's hex vars at run time; this
 * test is the parity guard instead: every brand and role value must equal the foundation's, light and dark, so a drift fails CI.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INFO, ROLES, TOKENS } from '../../packages/shared/src/foundation/tokens';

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
  it('light roles are the foundation cream roles, info is the steel', () => {
    const b = block(':root');
    const want: Record<string, string> = {
      background: ROLES.cream.ground,
      foreground: ROLES.cream.ink,
      'card-foreground': ROLES.cream.ink,
      border: ROLES.cream.line,
      input: ROLES.cream.line,
      'muted-foreground': ROLES.cream.muted,
      info: INFO.solid,
      'info-ink': INFO.ink,
    };
    for (const [name, hex] of Object.entries(want))
      expect(near(triplet(b, name), hexToHsl(hex)), `light --${name}`).toBe(true);
  });
  it('dark roles are the foundation night roles', () => {
    const b = block('\\.dark');
    const want: Record<string, string> = {
      background: ROLES.night.ground,
      card: ROLES.night.surface,
      foreground: ROLES.night.text,
      'card-foreground': ROLES.night.text,
      border: ROLES.night.line,
      input: ROLES.night.line,
      'muted-foreground': ROLES.night.muted,
      info: INFO.dark.solid,
      'info-ink': INFO.dark.ink,
    };
    for (const [name, hex] of Object.entries(want))
      expect(near(triplet(b, name), hexToHsl(hex)), `dark --${name}`).toBe(true);
  });
});
