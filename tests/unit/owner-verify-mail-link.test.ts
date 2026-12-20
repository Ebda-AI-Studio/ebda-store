// @vitest-environment jsdom
/**
 * The merchant (owner) verification mail and the admin page that opens it.
 *  1. The mail the identity service sends (`sendCodeMail`, kind email_verify) is fed into the admin page's REAL `takeEmailedLink`:
 *     the address and the 6 digit code come out, and the address bar is clean afterwards.
 *  2. The API's own no-store branch (`AuthService.sendVerificationEmail` without a storeId) used to mail
 *     `<admin>/verify-email?token=<hex>`, a link the admin page can never accept. It is unreachable on every deployed API; this
 *     fails if that stops being true, so nobody receives a dead link:
 *       - the production API Worker has no Postgres (no database proxy binding in its wrangler config), so `resendVerificationEmail` answers before it;
 *       - every other caller passes a store;
 *       - the branch itself sends nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

const h = vi.hoisted(() => ({ sent: [] as Array<Record<string, unknown>> }));
vi.mock('@api/config', () => ({
  config: { nodeEnv: 'production', adminUrl: 'https://store.ebda.app', resendApiKey: 're_x' },
}));
vi.mock('@api/services/mail-transport', () => ({ isMailTransportConfigured: () => true }));
vi.mock('@api/services/email.service', async () => {
  const actual = await vi.importActual<typeof import('@api/services/email.service')>(
    '@api/services/email.service'
  );
  return {
    ...actual,
    EmailService: { sendPlatformRaw: async (o: Record<string, unknown>) => void h.sent.push(o) },
  };
});
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { sendCodeMail } = await import('@api/lib/identity-directory');
const { takeEmailedLink } = await import('../../apps/admin/src/lib/emailed-link');

const root = join(__dirname, '../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

beforeEach(() => {
  h.sent = [];
});
afterEach(() => window.history.replaceState(null, '', '/'));

describe('the owner verification mail opens on the admin page', () => {
  it.each(['en', 'ar'] as const)(
    '%s: the mailed link goes through the real takeEmailedLink',
    async language => {
      await sendCodeMail({
        to: 'owner@example.com',
        kind: 'email_verify',
        code: '123456',
        language,
        firstName: 'Mona',
        ttlMinutes: 30,
      });
      expect(h.sent).toHaveLength(1);
      const href = /href="(https:\/\/store\.ebda\.app\/verify-email[^"]+)"/.exec(
        String(h.sent[0].html)
      )?.[1];
      expect(href).toBeTruthy();
      const url = new URL(href!.replace(/&amp;/g, '&'));
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      expect(takeEmailedLink()).toEqual({ email: 'owner@example.com', code: '123456' });
      expect(window.location.search + window.location.hash).toBe('');
    }
  );
});

describe('the no-store branch of AuthService.sendVerificationEmail stays unreachable', () => {
  const auth = read('apps/api/src/services/auth.service.ts');

  it('the production API Worker has no Postgres binding, so resendVerificationEmail answers before the branch', () => {
    expect(read('apps/api/wrangler.jsonc')).not.toMatch(/hyperdrive/i); // exempt in scripts/cf/decommission-neon.mjs RESIDUE_EXEMPT, with the reason
    const resend = auth.slice(auth.indexOf('static async resendVerificationEmail'));
    const guard = resend.indexOf('postgresRemovedOnThisWorker()');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(resend.indexOf('this.sendVerificationEmail('));
  });

  it('every call passes a store, and the branch sends nothing and throws', () => {
    // Stryker prints instrumented TypeScript on different lines and wraps operands.
    // Match the call arguments, not a particular source layout.
    const source = ts.createSourceFile('auth.service.ts', auth, ts.ScriptTarget.Latest, true);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
        node.expression.name.text === 'sendVerificationEmail'
      ) {
        calls.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(calls.map(call => call.arguments[3]?.getText(source))).toEqual([
      'storeId',
      'user.storeId',
    ]);
    expect(calls[0].arguments[4]?.getText(source)).toBe('data.language');
    const resendLanguage = calls[1].arguments[4];
    const hasLanguage = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) && node.text === 'language') ||
      Boolean(ts.forEachChild(node, child => (hasLanguage(child) ? true : undefined)));
    expect(resendLanguage && hasLanguage(resendLanguage)).toBe(true);
    const branch = auth.slice(auth.indexOf('Accounts with no storeId are merchants'));
    expect(branch.slice(0, branch.indexOf('\n  }\n'))).not.toMatch(
      /sendMerchantVerificationEmail|verificationUrl/
    );
    expect(branch).toMatch(/throw new AppError/);
    expect(auth).not.toMatch(/verify-email\?token=|emailedTokenPath\('\/verify-email'/);
  });

  it('the no-store check comes before any verification token is deleted or written', () => {
    const fn = auth.slice(
      auth.indexOf('static async sendVerificationEmail'),
      auth.indexOf('static async verifyEmail')
    );
    const guard = fn.indexOf('throw new AppError');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(fn.indexOf('verificationToken.deleteMany'));
    expect(guard).toBeLessThan(fn.indexOf('verificationToken.create'));
  });

  it('a resend for an account with no store gets the same generic answer, before any token work', () => {
    const resend = auth.slice(auth.indexOf('static async resendVerificationEmail'));
    const source = ts.createSourceFile('auth.service.ts', auth, ts.ScriptTarget.Latest, true);
    const containsNoStore = (node: ts.Node): boolean =>
      (ts.isPrefixUnaryExpression(node) &&
        node.operator === ts.SyntaxKind.ExclamationToken &&
        node.operand.getText(source) === 'user.storeId') ||
      Boolean(ts.forEachChild(node, child => (containsNoStore(child) ? true : undefined)));
    const returnsGeneric = (node: ts.Node): boolean =>
      (ts.isReturnStatement(node) &&
        Boolean(
          node.expression?.getText(source).includes('...GENERIC_RESEND_VERIFICATION_RESULT')
        )) ||
      Boolean(ts.forEachChild(node, child => (returnsGeneric(child) ? true : undefined)));
    const guarded: ts.IfStatement[] = [];
    const collect = (node: ts.Node): void => {
      if (
        ts.isIfStatement(node) &&
        containsNoStore(node.expression) &&
        returnsGeneric(node.thenStatement)
      )
        guarded.push(node);
      ts.forEachChild(node, collect);
    };
    collect(source);
    const resendStart = auth.indexOf('static async resendVerificationEmail');
    expect(resendStart).toBeGreaterThanOrEqual(0);
    const start = guarded.find(node => node.getStart(source) > resendStart)?.getStart(source);
    expect(start).toBeDefined();
    expect(start).toBeLessThan(resendStart + resend.indexOf('verificationToken.findFirst'));
    expect(start).toBeLessThan(resendStart + resend.indexOf('this.sendVerificationEmail('));
  });

  it('the comment in the API names the test file that exists', () => {
    expect(auth).not.toContain('owner-verify-mail-unreachable');
    expect(auth).toContain('tests/unit/owner-verify-mail-link.test.ts');
  });

  it('no other API code mails a merchant a token link to the admin verify page', () => {
    expect(read('apps/api/src/services/merchant-signup.service.ts')).not.toMatch(
      /sendVerificationEmail/
    );
    expect(read('apps/api/src/routes/merchant-signup.routes.ts')).not.toMatch(
      /sendVerificationEmail/
    );
  });
});
