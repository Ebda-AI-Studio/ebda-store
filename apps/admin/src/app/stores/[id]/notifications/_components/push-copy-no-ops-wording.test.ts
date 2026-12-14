import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import en from '@/i18n/messages/en.json';
import ar from '@/i18n/messages/ar.json';

// QA-100 P3: merchants must never see env / ops / protocol wording on the
// notifications + push screens.
const BANNED = /vapid|w3c|railway|env(ironment)?[ _-]?var|\.env\b|push api|wrangler|worker secret/i;

function strings(o: unknown, path = ''): Array<[string, string]> {
  if (typeof o === 'string') return [[path, o]];
  if (o && typeof o === 'object')
    return Object.entries(o).flatMap(([k, v]) => strings(v, `${path}.${k}`));
  return [];
}

describe('notifications/push merchant copy has no ops wording', () => {
  for (const [name, dict] of [
    ['en', en],
    ['ar', ar],
  ] as const) {
    it(`${name}: every notifications.* string is plain merchant language`, () => {
      const all = strings((dict as Record<string, unknown>).notifications, 'notifications');
      expect(all.length).toBeGreaterThan(20);
      expect(all.filter(([, s]) => BANNED.test(s)).map(([p]) => p)).toEqual([]);
    });
  }

  it('component string literals on the page do not hard-code ops wording', () => {
    const dir = join(__dirname, '..');
    const files = [
      join(dir, 'page.tsx'),
      ...readdirSync(__dirname)
        .filter(f => f.endsWith('.tsx') && !f.includes('.test.'))
        .map(f => join(__dirname, f)),
    ];
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const lit of src.match(/(['"`])(?:(?!\1)[^\\\n]|\\.)*\1|>[^<>{}\n]+</g) ?? [])
        if (BANNED.test(lit)) offenders.push(`${f}: ${lit}`);
    }
    expect(offenders).toEqual([]);
  });

  it('detector fails on the old copy', () => {
    expect(BANNED.test('Set VAPID keys on Railway')).toBe(true);
    expect(BANNED.test('uses the W3C Push API')).toBe(true);
  });
});
