// Shopper verify + resend on a REAL StoreDO (workerd), the flows a shopper hit on Amelia (2026-12-01):
// 1. the verification link, opened a second time after it already verified the account, said "Invalid link";
// 2. resend answered differently for unknown / unverified / already-verified addresses (an existence oracle) and the UI could
//    not tell the shopper "already verified, sign in";
// 3. the account emails had no preheader, so the inbox preview was built from body text.
// Host matrix: the link is built for the custom domain AND the <slug>.ebda.app host; the token works from either.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { StoreDO } from '../src/cf/store-do/store-do';
import { setCfBindings, type CfBindings } from '../src/cf/bindings';

const mails = vi.hoisted(() => ({
  verify: [] as Array<{ storeId: string; path: string }>,
  welcome: 0,
}));
vi.mock('../src/services/email.service', () => ({
  EmailService: {
    sendEmailVerification: async (storeId: string, d: { verificationPath: string }) => {
      mails.verify.push({ storeId, path: d.verificationPath });
    },
    sendWelcome: async () => {
      mails.welcome += 1;
    },
    sendDuplicateRegistrationNotice: async () => undefined,
  },
}));

import { CustomerAuthClient, mintScopedToken } from '../src/lib/customer-auth';
import {
  CustomerAuthFlows,
  GENERIC_RESEND_VERIFICATION_RESULT,
} from '../src/services/customer-auth-flows';
import { emailedTokenPath, storefrontAuthLink } from '../src/lib/storefront-auth-link';
import { emailVerificationTemplate } from '../src/services/email-templates/email-verification';
import { resendVerificationTemplate } from '../src/services/email-templates/resend-verification';
import { welcomeTemplate } from '../src/services/email-templates/welcome';
import { passwordResetTemplate } from '../src/services/email-templates/password-reset';
import { duplicateRegistrationTemplate } from '../src/services/email-templates/duplicate-registration';
import { TEST_PASSWORD_HASH } from '../workers-test/fixtures/test-password-hash';

const e = env as unknown as { STORE_DO: DurableObjectNamespace<StoreDO> };
const stub = (s: string) => e.STORE_DO.get(e.STORE_DO.idFromName(s));
const HOUR = 3_600_000;

async function register(storeId: string, email: string, id: string): Promise<string> {
  const t = mintScopedToken(storeId);
  await new CustomerAuthClient(storeId).call('register', {
    id,
    email,
    passwordHash: TEST_PASSWORD_HASH,
    firstName: 'A',
    lastName: 'B',
    verification: { tokenHash: t.hash, expiresAt: Date.now() + 24 * HOUR, rowId: `v-${id}` },
  });
  return t.token;
}
/** Age every email token of this store's DO (the resend gap and the link expiry are measured against Date.now()). */
const ageTokens = (storeId: string, ms: number, field: 'created_at' | 'expires_at') =>
  runInDurableObject(stub(storeId), (d: StoreDO) => {
    (d as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec(
      `UPDATE _cauth_tokens SET ${field} = ${field} - ?`,
      ms
    );
  });
const refreshRows = (storeId: string) =>
  runInDurableObject(
    stub(storeId),
    (d: StoreDO) =>
      (d as unknown as { ctx: DurableObjectState }).ctx.storage.sql
        .exec('SELECT COUNT(*) AS n FROM _cauth_refresh')
        .one().n as number
  );

beforeAll(() => {
  setCfBindings(e as unknown as CfBindings);
});

describe('verify link: idempotent for the account it verified, on both hosts', () => {
  for (const host of [
    { name: 'custom domain', store: { slug: 'amelia-vr-1', domain: 'ameliaaurum.test' } },
    { name: '<slug>.ebda.app', store: { slug: 'amelia-vr-2', domain: null } },
  ]) {
    it(`${host.name}: the link opened twice verifies once and then says "already verified" (no session minted)`, async () => {
      const S = `svr-${host.store.slug}`;
      const token = await register(S, 'shopper@x.test', `u-${S}`);
      const link = new URL(
        storefrontAuthLink(host.store, 'en', emailedTokenPath('/auth/verify-email', token))
      );
      expect(link.host).toBe(host.store.domain ?? `${host.store.slug}.ebda.app`);
      expect(link.search).toBe('');
      const presented = new URLSearchParams(link.hash.slice(1)).get('token')!;
      const c = new CustomerAuthClient(S);

      const welcomesBefore = mails.welcome;
      await expect(CustomerAuthFlows.verifyEmail(c, presented)).resolves.toEqual({
        success: true,
        message: 'Email verified successfully',
      });
      // the second open (in-app browser -> Safari, a preview that ran the page first, a re-tap)
      await expect(CustomerAuthFlows.verifyEmail(c, presented)).resolves.toEqual({
        success: true,
        message: 'Email already verified',
      });
      await expect(CustomerAuthFlows.verifyEmail(c, presented)).resolves.toMatchObject({
        message: 'Email already verified',
      });
      // one welcome mail, and verifying never signs anybody in
      await vi.waitFor(() => expect(mails.welcome).toBe(welcomesBefore + 1));
      expect(await refreshRows(S)).toBe(0);
    });
  }

  it('an unknown token stays TOKEN_INVALID and an expired redeemed one stays TOKEN_EXPIRED', async () => {
    const S = 'svr-expiry';
    const token = await register(S, 'late@x.test', 'u-late');
    const c = new CustomerAuthClient(S);
    await expect(CustomerAuthFlows.verifyEmail(c, mintScopedToken(S).token)).rejects.toMatchObject({
      code: 'TOKEN_INVALID',
    });
    await CustomerAuthFlows.verifyEmail(c, token);
    await ageTokens(S, 25 * HOUR, 'expires_at');
    await expect(CustomerAuthFlows.verifyEmail(c, token)).rejects.toMatchObject({
      code: 'TOKEN_EXPIRED',
    });
  });
});

describe('resend: one answer for every account state', () => {
  it('unknown / unverified-too-soon / unverified / already-verified answer byte-identically; only an unverified account past the gap is mailed', async () => {
    const S = 'svr-resend';
    await register(S, 'fresh@x.test', 'u-fresh'); // unverified, its link is seconds old
    await register(S, 'old@x.test', 'u-old');
    const verifiedToken = await register(S, 'done@x.test', 'u-done');
    const c = new CustomerAuthClient(S);
    await CustomerAuthFlows.verifyEmail(c, verifiedToken);
    // only u-old's link is past the resend gap
    await runInDurableObject(stub(S), (d: StoreDO) => {
      (d as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec(
        `UPDATE _cauth_tokens SET created_at = created_at - ? WHERE user_id = 'u-old'`,
        HOUR
      );
    });

    const before = mails.verify.length;
    const answers = [];
    for (const email of ['nobody@x.test', 'fresh@x.test', 'old@x.test', 'done@x.test'])
      answers.push(JSON.stringify(await CustomerAuthFlows.resend(c, email)));
    expect(new Set(answers).size).toBe(1);
    expect(answers[0]).toBe(JSON.stringify(GENERIC_RESEND_VERIFICATION_RESULT));

    await vi.waitFor(() => expect(mails.verify.length).toBe(before + 1));
    expect(mails.verify[mails.verify.length - 1]!.storeId).toBe(S);
  });
});

describe('account email preheaders', () => {
  const templates = {
    emailVerificationTemplate,
    resendVerificationTemplate,
    welcomeTemplate,
    passwordResetTemplate,
    duplicateRegistrationTemplate,
  };
  for (const [name, t] of Object.entries(templates)) {
    it(`${name}: a friendly preheader in en + ar, never an address`, () => {
      for (const lang of ['en', 'ar'] as const) {
        const p = t.preheader[lang]('Amelia Aurum');
        expect(p).toContain('Amelia Aurum');
        expect(p).not.toMatch(/@/);
        expect(p.length).toBeLessThan(140);
      }
      expect(t.preheader.ar('x')).toMatch(/[؀-ۿ]/);
    });
  }

  it('the branded shell puts the preheader first in the body, hidden, escaped', async () => {
    const { renderBrandedShell } = await vi.importActual<
      typeof import('../src/services/email.service')
    >('../src/services/email.service');
    const html = renderBrandedShell('<p>BODYMARK</p>', {
      name: 'S',
      preheader: 'Hi <b>there</b>',
    });
    const body = html.slice(html.indexOf('<body'));
    expect(body.indexOf('class="preheader"')).toBeGreaterThan(0);
    expect(body.indexOf('class="preheader"')).toBeLessThan(body.indexOf('BODYMARK'));
    expect(body).toContain('display:none');
    expect(body).toContain('Hi &lt;b&gt;there&lt;/b&gt;');
    expect(renderBrandedShell('<p>b</p>', { name: 'S' })).not.toContain('class="preheader"');
  });
});
