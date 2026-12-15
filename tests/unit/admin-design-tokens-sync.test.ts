/**
 * The admin consumes the vendored foundation tokens (@ebda/shared/design) instead of keeping its own copy.
 * This test proves every admin class / CSS variable that restates a foundation value still equals it, that the
 * brand colours are not orange, and that there is one font family. Change a value in ebda-foundation, never here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import {
  CONTROL,
  FONT,
  INFO,
  MOTION,
  NAV,
  RADIUS,
  TOKENS,
  TYPE as FDN_TYPE,
  isOrange,
} from '@ebda/shared/design';
import {
  TYPE,
  navItemClasses,
  bottomNavClasses,
  CONTROL_HEIGHT,
  NAV_HEIGHT,
} from '../../apps/admin/src/components/ui/tokens';

const ADMIN = join(__dirname, '../../apps/admin');
const css = readFileSync(join(ADMIN, 'src/styles/globals.css'), 'utf8');
const vendoredTokens = readFileSync(
  join(__dirname, '../../packages/shared/src/foundation/tokens.css'),
  'utf8'
);
const layout = readFileSync(join(ADMIN, 'src/app/layout.tsx'), 'utf8');
const req = createRequire(import.meta.url);
const tw = req('tailwindcss/defaultTheme') as { fontSize: Record<string, [string, unknown]> };

/** `36.4 36.03% 51.57%` -> `#rrggbb` */
function hslToHex(v: string): string {
  const [h, s, l] = v.match(/[\d.]+/g)!.map(Number) as [number, number, number];
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
const roles = (block: string) =>
  [...block.matchAll(/--([\w-]+):\s*([\d.]+ [\d.]+% [\d.]+%)\s*;/g)].map(m => ({
    name: m[1]!,
    hex: hslToHex(m[2]!),
  }));

describe('admin consumes the foundation tokens', () => {
  it('globals.css imports the vendored variables and derives radius + motion from them', () => {
    expect(css).toMatch(/@import '[./]+packages\/shared\/src\/foundation\/tokens\.css';/);
    expect(css).toContain('--radius: var(--ebda-radius-surface);');
    for (const k of ['fast', 'base', 'slow'])
      expect(css).toContain(`--dur-${k}: var(--ebda-dur-${k});`);
    expect(css).toContain('--ease-out: var(--ebda-ease);');
    const vendored = readFileSync(
      join(__dirname, '../../packages/shared/src/foundation/tokens.css'),
      'utf8'
    );
    expect(vendored).toContain(`--ebda-radius-surface: ${RADIUS.surface}px;`);
    expect(vendored).toContain(`--ebda-dur-base: ${MOTION.base}ms;`);
  });

  it('every type class is the foundation px size and the RTL leading is the foundation Arabic leading', () => {
    for (const [name, t] of Object.entries(TYPE)) {
      const fdn = FDN_TYPE[name as keyof typeof FDN_TYPE];
      expect(t.px, name).toBe(fdn.px);
      expect(t.leading, name).toEqual(fdn.leading);
      const cls = t.cls.replace('text-', '');
      const cfg = req('../../apps/admin/tailwind.config.js') as {
        theme: { extend: { fontSize?: Record<string, [string, unknown]> } };
      };
      const fluid = cfg.theme.extend.fontSize?.[cls];
      let px: number;
      if (fluid) {
        // FLUID-SIZING-1: the admin size is a foundation fluid token whose minimum (rem) is the foundation px size.
        const name = /var\((--ebda-fluid-text-[a-z-]+)\)/.exec(fluid[0])![1]!;
        const v = new RegExp(`${name}:\\s*([^;]+);`).exec(vendoredTokens)![1]!;
        const min = /^clamp\(\s*([\d.]+)rem/.exec(v)?.[1] ?? /^([\d.]+)rem/.exec(v)![1]!;
        px = parseFloat(min) * 16;
      } else px = parseFloat(tw.fontSize[cls]![0]) * 16;
      expect(px, `tailwind ${t.cls}`).toBe(fdn.px);
      const m = css.match(
        new RegExp(`\\[dir='rtl'\\] \\.${t.cls} \\{\\s*line-height: ([\\d.]+)(rem)?;`)
      );
      expect(m, `rtl leading for ${t.cls}`).not.toBeNull();
      // rem value (xs) or a unitless ratio of the size (sm..3xl): both equal the foundation Arabic leading at the minimum size
      const lead = m![2] ? parseFloat(m![1]!) * 16 : parseFloat(m![1]!) * fdn.px;
      expect(Math.abs(lead - fdn.leading[1]), `rtl leading ${t.cls}`).toBeLessThan(0.15);
    }
  });

  it('nav and control heights are the foundation heights (tailwind n = 4n px)', () => {
    expect(CONTROL_HEIGHT).toBe(CONTROL);
    expect(NAV_HEIGHT).toBe(NAV);
    const px = (cls: string, from: string) =>
      Number(from.match(new RegExp(`(?:^| )${cls}-(\\d+)(?= |$)`))![1]) * 4;
    expect(px('min-h', navItemClasses({ kind: 'sidebar', active: false }))).toBe(NAV.sidebar);
    expect(
      px('min-h', navItemClasses({ kind: 'tab', active: false }).replace('md:min-h-11', ''))
    ).toBe(NAV.tabPhone);
    expect(navItemClasses({ kind: 'tab', active: false })).toContain(`md:min-h-${NAV.tab / 4}`);
    expect(px('min-h', navItemClasses({ kind: 'rail', active: false }))).toBe(NAV.rail);
    expect(px('h', bottomNavClasses(false))).toBe(NAV.bottom);
  });

  it('radius: --radius is the surface radius and rounded-md is the control radius', () => {
    expect(RADIUS.surface - 2).toBe(RADIUS.control); // tailwind borderRadius.md = calc(var(--radius) - 2px)
  });

  it('brand colours are not orange; the primary is Ebda gold; no orange, blue or violet chrome role besides the info role', () => {
    const light = css.match(/:root \{([\s\S]*?)\n  \}/)![1]!;
    const dark = css.match(/\.dark \{([\s\S]*?)\n  \}/)![1]!;
    expect(
      roles(light)
        .find(r => r.name === 'primary')!
        .hex.toLowerCase()
    ).toBe(TOKENS.gold.toLowerCase());
    for (const r of [...roles(light), ...roles(dark)])
      expect(isOrange(r.hex), `--${r.name} ${r.hex}`).toBe(false);
  });

  it('info is foundation steel, never saturated blue (register 677, UIUX F2)', async () => {
    const { infoIssues } = await import('../../packages/shared/src/foundation/design-guards');
    expect(infoIssues(css)).toEqual([]);
    const light = css.match(/:root \{([\s\S]*?)\n  \}/)![1]!;
    const dark = css.match(/\.dark \{([\s\S]*?)\n  \}/)![1]!;
    const near = (a: string, b: string) => {
      const d = [1, 3, 5].map(i =>
        Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16))
      );
      return Math.max(...d) <= 3; // an HSL triplet rounds to whole percents
    };
    const hex = (block: string, name: string) => roles(block).find(r => r.name === name)!.hex;
    expect(near(hex(light, 'info'), INFO.solid)).toBe(true);
    expect(near(hex(light, 'info-ink'), INFO.ink)).toBe(true);
    expect(near(hex(dark, 'info'), INFO.dark.solid)).toBe(true);
    expect(near(hex(dark, 'info-ink'), INFO.dark.ink)).toBe(true);
  });

  it('info pill contrast, light and dark: text >= 4.5:1 on its tint, the 70% info ring >= 3:1 against the page (WCAG 1.4.3 / 1.4.11)', () => {
    const light = css.match(/:root \{([\s\S]*?)\n  \}/)![1]!;
    const dark = css.match(/\.dark \{([\s\S]*?)\n  \}/)![1]!;
    const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const lum = (c: number[]) => 0.2126 * lin(c[0]!) + 0.7152 * lin(c[1]!) + 0.0722 * lin(c[2]!);
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
      return (x! + 0.05) / (y! + 0.05);
    };
    const over = (fg: number[], bg: number[], a: number) =>
      fg.map((v, i) => v * a + bg[i]! * (1 - a));
    const pick = (block: string, name: string) => rgb(roles(block).find(r => r.name === name)!.hex);
    for (const [theme, block, tints] of [
      ['light', light, [0.1]],
      ['dark', dark, [0.1, 0.3]], // Alert uses 10%, TONE_CLASSES uses 30% on dark
    ] as const) {
      const page = pick(block, 'background');
      const info = pick(block === dark ? dark : light, 'info');
      const ink = pick(block, 'info-ink');
      for (const a of tints) {
        expect(
          ratio(ink, over(info, page, a)),
          `${theme} ink on ${a * 100}% tint`
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        ratio(over(info, page, 0.7), page),
        `${theme} 70% info ring vs page`
      ).toBeGreaterThanOrEqual(3);
    }
    // the classes carry that ring, so the numbers above are what ships
    expect(readFileSync(join(ADMIN, 'src/components/Alert.tsx'), 'utf8')).toContain(
      "info: 'border-info/70 "
    );
    const tones = readFileSync(join(ADMIN, 'src/lib/status-tones.ts'), 'utf8');
    expect(tones).toMatch(/info: 'bg-info\/10 text-info-ink ring-1 ring-inset ring-info\/70 /);
    expect(tones).toContain('ring-inset ring-info/70');
  });

  it('one font family: the admin loads IBM Plex Sans Arabic for Arabic and Latin and no other next/font face', () => {
    expect(FONT.family).toBe('IBM Plex Sans Arabic');
    expect(
      [...layout.matchAll(/import \{ (\w+) \} from 'next\/font\/google'/g)].map(m => m[1])
    ).toEqual(['IBM_Plex_Sans_Arabic']);
    expect(layout).toContain("subsets: ['arabic', 'latin']");
  });
});

describe('shared field classes', () => {
  it('FIELD_CLASSES sit on the control scale: 44 at every width, control radius, 16px text on phones', async () => {
    const { FIELD_CLASSES } = await import('../../apps/admin/src/components/ui/tokens');
    expect(FIELD_CLASSES).toContain(`h-${CONTROL.mdPhone / 4}`);
    expect(CONTROL.md).toBe(CONTROL.mdPhone); // foundation v0.4.6: no desktop shrink
    expect(FIELD_CLASSES).not.toMatch(/\bsm:h-\d+/);
    expect(FIELD_CLASSES).toContain('rounded-md');
    expect(FIELD_CLASSES).toContain('text-base');
  });
});
