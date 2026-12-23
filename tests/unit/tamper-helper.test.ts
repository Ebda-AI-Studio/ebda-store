// @repo-wide-guard
/** A "tampered token" test must really tamper: fixed letters over the end of a token sometimes change nothing. */
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tamper } from '../helpers/tamper';

const ROOT = join(__dirname, '../..');
/**
 * Fixed letters written over the end of a token: `x.slice(0, -2) + 'xx'`, `${x.slice(0, -2)}AA`, with any
 * count, with substring, from the length, or as `x.replace(/..$/, 'xx')`.
 */
const OVERWRITTEN_END =
  /\.(?:slice|substring)\(\s*0\s*,\s*(?:-\s*\d+|[\w.!?]+\.length\s*-\s*\d+)\s*\)\s*(?:\+|\}[A-Za-z0-9=_])|\.replace\(\s*\/\.(?:\.*|\{\d+\})\$\/\s*,/;

describe('tamper', () => {
  it.each(['base64url', 'base64', 'hex'] as const)('changes the bytes of every %s MAC', enc => {
    const unchanged: string[] = [];
    for (const size of [12, 16, 20, 32]) {
      for (let i = 0; i < 5_000; i++) {
        const mac = createHmac('sha256', 'k').update(`${enc}${size}:${i}`).digest();
        const signed = mac.subarray(0, size).toString(enc);
        const bad = tamper(signed);
        if (bad.length !== signed.length || Buffer.from(bad, enc).equals(Buffer.from(signed, enc)))
          unchanged.push(signed);
      }
    }
    expect(unchanged).toEqual([]);
  });

  it('keeps the payload of a two-part token', () => {
    expect(tamper('payload.c2lnbmF0dXJl').split('.')[0]).toBe('payload');
  });
});

describe('no test overwrites the end of a token by hand', () => {
  it('sees the forms it must refuse', () => {
    for (const bad of [
      "t.slice(0, -2) + 'xx'",
      "token.slice(0, -1) + (last === 'A' ? 'B' : 'A')",
      '`${s!.slice(0, -2)}AA`',
      "sig.substring(0, sig.length - 3) + 'abc'",
      "mac.replace(/..$/, 'xx')",
    ])
      expect(bad).toMatch(OVERWRITTEN_END);
    for (const fine of [
      'secret.slice(0, -1), `x`',
      '`${base.slice(0, -1)}/path`',
      '`${ORDER.slice(0, -2)}${n}`',
      'tamper(t)',
    ])
      expect(fine).not.toMatch(OVERWRITTEN_END);
  });

  it('in any test file', () => {
    const files = execFileSync(
      'git',
      [
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        'tests',
        'apps',
        'packages',
      ],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    )
      .split('\0')
      .filter(f =>
        /(\.(test|spec)\.tsx?$)|(^tests\/.*\.tsx?$)|(\/workers-(do|test)\/.*\.ts$)/.test(f)
      )
      .filter(f => f !== 'tests/unit/tamper-helper.test.ts');
    expect(files.length).toBeGreaterThan(500);
    const bad = files.filter(f => OVERWRITTEN_END.test(readFileSync(join(ROOT, f), 'utf8')));
    expect(bad, 'use tamper() from tests/helpers/tamper').toEqual([]);
  });
});
