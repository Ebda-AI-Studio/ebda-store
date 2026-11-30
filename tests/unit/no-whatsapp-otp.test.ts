/** Decision 46 / D09-027: no WhatsApp login or reset codes (Meta charges per authentication message). No wrangler config or source may bring the channel back. */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
// Built from parts so this file never matches its own scan.
const NEEDLES = [
  ['WHATSAPP', 'OTP'].join('_'),
  ['whatsapp', 'otp'].join('-'),
  ['PlatformO', 'tp'].join(''),
];
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter(Boolean)
  .filter(f => existsSync(join(ROOT, f)));

describe('no WhatsApp OTP channel (D09-027)', () => {
  it('no wrangler config names a WhatsApp OTP binding or flag', () => {
    const configs = tracked.filter(f => /(^|\/)wrangler[^/]*\.(jsonc|json|toml)$/.test(f));
    expect(configs.length).toBeGreaterThan(0);
    const hits = configs.filter(f =>
      NEEDLES.some(n => readFileSync(join(ROOT, f), 'utf8').includes(n))
    );
    expect(hits).toEqual([]);
  });

  it('no source or type file names the binding, the flag or the removed module', () => {
    const files = tracked.filter(f => /^(apps|packages)\/.*\.(ts|tsx|mts|js|mjs)$/.test(f));
    expect(files.length).toBeGreaterThan(100);
    const hits = files.filter(f =>
      NEEDLES.some(n => readFileSync(join(ROOT, f), 'utf8').includes(n))
    );
    expect(hits).toEqual([]);
  });

  it('the removed module is gone', () => {
    expect(existsSync(join(ROOT, 'apps/accounts/src/whatsapp-otp.ts'))).toBe(false);
  });
});
