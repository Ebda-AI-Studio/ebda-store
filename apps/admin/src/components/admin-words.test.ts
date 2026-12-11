import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * An unset platform assistant ceiling is treated as OFF by the code (smart-layer/controls.ts: `flags.global?.mode ?? 'off'`),
 * so the select must not say "No limit": it must say the effective result, in both languages.
 */
const read = (lang: string) =>
  JSON.parse(
    readFileSync(resolve(process.cwd(), `apps/admin/src/i18n/messages/${lang}.json`), 'utf8')
  );

describe('platform assistant ceiling, unset option label', () => {
  it('says unset is the same as Off (en)', () => {
    const label: string = read('en').platformSettings.assistant.modes.inherit;
    expect(label).not.toMatch(/no limit/i);
    expect(label).toMatch(/off/i);
  });

  it('says unset is the same as closed (ar)', () => {
    const label: string = read('ar').platformSettings.assistant.modes.inherit;
    expect(label).not.toContain('من غير حد');
    expect(label).toContain('مقفول');
  });
});

describe('super-admin user form words', () => {
  it('the role hint never shows the raw token super_admin, in either language', () => {
    for (const lang of ['en', 'ar']) {
      const m = read(lang);
      const find = (v: unknown): string[] =>
        typeof v === 'object' && v
          ? Object.entries(v).flatMap(([k, x]) =>
              k === 'roleHint' && typeof x === 'string' ? [x] : find(x)
            )
          : [];
      const hint = Object.values(m).flatMap(v => find(v));
      expect(hint.length, lang).toBeGreaterThan(0);
      for (const h of hint) expect(h, lang).not.toContain('super_admin');
    }
  });
});

describe('user form active switch and short select labels', () => {
  it('the active switch is the shared Toggle (the old hand-made one drew its knob outside the track in Arabic)', () => {
    const src = readFileSync(
      resolve(process.cwd(), 'apps/admin/src/app/users/[id]/page.tsx'),
      'utf8'
    );
    expect(src).toContain('<Toggle');
    expect(src).not.toContain('peer-checked:after:translate-x-full');
  });

  it('the unset ceiling option is short enough for a phone select and the hint carries the consequence', () => {
    for (const lang of ['en', 'ar']) {
      const a = read(lang).platformSettings.assistant;
      expect(a.modes.inherit.length, lang).toBeLessThanOrEqual(24);
      expect(a.modeHint.length, lang).toBeGreaterThan(a.modes.inherit.length);
    }
  });
});
