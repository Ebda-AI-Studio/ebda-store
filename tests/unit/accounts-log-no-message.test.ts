/**
 * No Worker log line of the identity service carries an error's message: a mail provider's message can hold the address it was
 * sending to. Log the class (`errorClass`, apps/accounts/src/audit-log.ts) instead.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../../apps/accounts/src');
const LOG_WITH_MESSAGE = /(?:console\.(?:log|warn|error|info|debug)|logEvent)\([^;]*?\.message\b/;

describe('apps/accounts log lines', () => {
  it('the pattern sees a message passed to a log call over several lines', () => {
    expect(
      LOG_WITH_MESSAGE.test('console.error(\n  JSON.stringify({ error: (e as Error).message })\n);')
    ).toBe(true);
    expect(LOG_WITH_MESSAGE.test('console.error(JSON.stringify({ error: errorClass(e) }));')).toBe(
      false
    );
  });

  it('no file logs an error message', () => {
    const files = readdirSync(DIR, { recursive: true, encoding: 'utf8' }).filter(f =>
      f.endsWith('.ts')
    );
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter(f => LOG_WITH_MESSAGE.test(readFileSync(join(DIR, f), 'utf8')))).toEqual(
      []
    );
  });
});
