/**
 * Decisions 35 + 36: only the two INVITATION call sites in the identity service may lengthen a code's life (an invite outlives a
 * reset: Opus ruling 2026-12-01). The forgot-password path must always use the default lifetime, which the accounts workerd test
 * (apps/accounts/test/otp-ttl-policy.test.ts) bounds at 30 minutes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PASSWORD_RESET_TTL_MINUTES } from '@ebda/shared';

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const src = strip(readFileSync(join(__dirname, '../../apps/accounts/src/app.ts'), 'utf8'));

/** The body of one exported function: from its signature to the next top-level `export` / `/**`. */
const fnBody = (name: string) => {
  const i = src.indexOf(`export async function ${name}(`);
  expect(i, `${name} not found`).toBeGreaterThan(-1);
  const rest = src.slice(i + 10);
  const next = rest.search(/\n(export |async function |function )/);
  return rest.slice(0, next === -1 ? undefined : next);
};

describe('reset-link and code lifetime policy (Decisions 35 + 36)', () => {
  it('the shared reset-link lifetime (API token + the pages that promise it) is <= 30 minutes', () => {
    expect(PASSWORD_RESET_TTL_MINUTES).toBeLessThanOrEqual(30);
  });

  it('forgot-password never overrides the code lifetime', () => {
    const body = fnBody('forgotPasswordFor');
    expect(body).toContain("issueAndMail(env, user, 'password_reset', 'password_reset')");
    expect(body).not.toMatch(/ttlMinutes/);
  });

  it('only the staff-invite and chat-invite functions set a longer lifetime, and each is the 24 h invitation', () => {
    // every `ttlMinutes: <value>` except the lines that merely report the lifetime actually used: the OTP message, and the
    // sign-in code message (LOGIN_CODE_TTL_MINUTES: its own table, pinned <= 10 by apps/accounts/test/login-code.test.ts)
    const overrides = [...src.matchAll(/ttlMinutes:\s*([^,\n]+)/g)]
      .map(m => m[1].trim())
      .filter(
        v => v !== 'opts.ttlMinutes ?? OTP_TTL_MINUTES[type]' && v !== 'LOGIN_CODE_TTL_MINUTES'
      );
    expect(overrides).toEqual(['24 * 60', '24 * 60']);
    expect(fnBody('inviteFor')).toMatch(/ttlMinutes:\s*24 \* 60/);
    expect(fnBody('inviteChatMemberFor')).toMatch(/ttlMinutes:\s*24 \* 60/);
  });
});
