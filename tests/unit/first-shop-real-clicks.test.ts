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
  // any owner: test.skip, test.describe.only, testInfo.fixme, test.info().fail
  ['a skipped or softened test', /\.(skip|fixme|fail|only|soft)\b|\bretries\b/],
  // Only the BROWSER maps every host to the local stack. A request from Node would go to the real ebda.app.
  [
    'a request that can leave this machine',
    /\brequest\.(get|post|put|patch|delete|head|fetch|newContext)\(|\bfetch\((?!CONTROL|`\$\{CONTROL\})/,
  ],
];
const offences = (source: string) => FORBIDDEN.filter(([, re]) => re.test(source)).map(([n]) => n);

describe('first-shop journey: real clicks only', () => {
  const files = readdirSync(DIR).filter(f => f.endsWith('.ts'));
  it('has files to check', () => expect(files).toContain('journey.e2e.ts'));
  it.each(files)('%s', f => expect(offences(readFileSync(path.join(DIR, f), 'utf8'))).toEqual([]));
  it('the whole suite runs once: no retries, no single test, no selection on the command line', () => {
    const root = path.resolve(__dirname, '../..');
    const config = readFileSync(path.join(root, 'playwright.first-shop.config.ts'), 'utf8');
    expect(config.match(/\bretries\b.*/g)).toEqual(['retries: 0,']);
    expect(config).toMatch(/\n {2}forbidOnly: true,\n/);
    expect(config).not.toMatch(/\b(grep|grepInvert|testIgnore|maxFailures|projects)\s*:/);
    const workflow = readFileSync(
      path.join(root, '.github/workflows/first-shop-journey.yml'),
      'utf8'
    );
    expect(workflow.match(/playwright test.*?(?= 2>&1)/g)).toEqual([
      'playwright test -c playwright.first-shop.config.ts',
    ]);
    expect(workflow).not.toMatch(/continue-on-error|\|\| true/);
  });
  it('the check itself can fail', () => {
    expect(offences('await b.click({ force: true })')).toEqual(['a forced action']);
    expect(offences("await page.evaluate(() => document.querySelector('b').click())")).toHaveLength(
      1
    );
    for (const s of [
      "test.skip('x')",
      "test.describe.skip('x')",
      "test.describe.serial.only('x')",
      'test.info().fixme()',
      'testInfo.fail()',
      'await expect.soft(b).toBeVisible()',
      "test.describe.configure({ mode: 'serial', retries: 2 })",
    ])
      expect(offences(s), s).toEqual(['a skipped or softened test']);
    for (const s of [
      'await page.request.get(ADMIN)',
      'await fetch(`${ADMIN}/x`)',
      "fetch('https://a.test')",
    ])
      expect(offences(s)).toEqual(['a request that can leave this machine']);
    expect(offences('fetch(CONTROL + p); fetch(`${CONTROL}/sql`)')).toEqual([]);
  });
});
