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
