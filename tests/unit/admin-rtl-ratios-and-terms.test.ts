/**
 * Two classes the live check found in Arabic:
 *   - "44 / 45" written as two numbers around a slash is shown turned round («45 / 44») in a right-to-left line, unless the
 *     pair is isolated as left-to-right;
 *   - two-step verification had two Arabic names, one on the banner and another on the page it leads to.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');

function files(dir: string, wanted: RegExp): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap(name => {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) return files(rel, wanted);
    return wanted.test(name) && !/\.test\./.test(name) ? [rel] : [];
  });
}
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

/** Not two bare numbers: two names, or a count already inside its own words («تم توصيل 5 / 10» reads right as it is). */
const NOT_A_PAIR = /\{(gov|a)\.en\} \/ \{(gov|a)\.ar\}|t\('deliveredCount'/;

function leaves(value: unknown, key: string): [string, string][] {
  if (typeof value === 'string') return [[key, value]];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    leaves(v, key ? `${key}.${k}` : k)
  );
}

describe('a pair of numbers around a slash keeps its order in Arabic', () => {
  it('on screen: every such pair sits in an element marked left-to-right', () => {
    const bare = ['apps/admin/src', 'apps/orders/src']
      .flatMap(dir => files(dir, /\.tsx$/))
      .flatMap(file =>
        read(file)
          .split('\n')
          .flatMap((line, i, all) => {
            if (!/\}\s*\/(\{' '\})?\s*(\{|$)/.test(line) || NOT_A_PAIR.test(line)) return [];
            if (/className=|href=|src=|=\{`|import /.test(line)) return [];
            const around = all.slice(Math.max(0, i - 2), i + 1).join('\n');
            return around.includes('dir="ltr"') ? [] : [`${file}:${i + 1}`];
          })
      );
    expect(bare).toEqual([]);
  });

  it('in the Arabic messages: every such pair is inside a left-to-right isolate', () => {
    const messages = JSON.parse(read('apps/admin/src/i18n/messages/ar.json')) as unknown;
    const bare = leaves(messages, '')
      .filter(([, text]) => /\}\s*\/\s*\{/.test(text) && !/\u2066[^\u2069]*\}\s*\/\s*\{/.test(text))
      .map(([key]) => key);
    expect(bare).toEqual([]);
  });
});

describe('two-step verification has one Arabic name', () => {
  it('«التحقق بخطوتين» everywhere the merchant reads it', () => {
    const where = [
      'apps/admin/src/i18n/messages/ar.json',
      ...files('apps/admin/src/i18n/fragments', /\.ar\.json$/),
      'apps/orders/src/i18n/messages.ts',
      ...files('apps/help/content/ar', /\.mdx$/),
    ];
    expect(
      where.filter(file => /(المصادقة|للمصادقة) الثنائية|تسجيل الدخول بخطوتين/.test(read(file)))
    ).toEqual([]);
  });
});
