import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The first-shop journey proves that a PERSON can press each button. A forced or scripted click also "works" on a button that lies
// under something else, so none of those ways may enter the suite; nor may a step be skipped or retried into green.
const DIR = path.resolve(__dirname, '../first-shop-e2e');
const FORBIDDEN: Array<[string, RegExp]> = [
  ['a forced action', /\bforce\s*:/],
  ['a synthetic event', /\bdispatchEvent\b/],
  ['a click from page script', /evaluate[\s\S]{0,200}\.(click|submit|requestSubmit)\(/],
  ['a skipped or softened test', /\btest\.(skip|fixme|fail|only)\b|\bexpect\.soft\b|\bretries\b/],
  // Only the BROWSER maps every host to the local stack. A request from Node would go to the real ebda.app.
  [
    'a request that can leave this machine',
    /\brequest\.(get|post|put|patch|delete|head|fetch|newContext)\(|\bfetch\((?!CONTROL|`\$\{CONTROL\})/,
  ],
];
export const offences = (source: string) =>
  FORBIDDEN.filter(([, re]) => re.test(source)).map(([n]) => n);

describe('first-shop journey: real clicks only', () => {
  const files = readdirSync(DIR).filter(f => f.endsWith('.ts'));
  it('has files to check', () => expect(files).toContain('journey.e2e.ts'));
  it.each(files)('%s', f => expect(offences(readFileSync(path.join(DIR, f), 'utf8'))).toEqual([]));
  it('the check itself can fail', () => {
    expect(offences('await b.click({ force: true })')).toEqual(['a forced action']);
    expect(offences("await page.evaluate(() => document.querySelector('b').click())")).toHaveLength(
      1
    );
    expect(offences("test.skip('x')")).toEqual(['a skipped or softened test']);
    for (const s of [
      'await page.request.get(ADMIN)',
      'await fetch(`${ADMIN}/x`)',
      "fetch('https://a.test')",
    ])
      expect(offences(s)).toEqual(['a request that can leave this machine']);
    expect(offences('fetch(CONTROL + p); fetch(`${CONTROL}/sql`)')).toEqual([]);
  });
});
