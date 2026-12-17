/**
 * ONE password policy (2026-11-17). The storefront register form checked only "8+" while the API also required upper,
 * lower, digit and symbol, and a 400 told the shopper nothing. These tests pin: the rules, that the API schemas, the
 * accounts schema and the client validators all derive from the SAME module, and that no copy of the rule regexes is
 * left behind in any consumer.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod/v3';
import {
  PASSWORD_MAX_LENGTH,
  addPasswordPolicyIssues,
  failedPasswordRules,
  isPasswordAcceptable,
  isPasswordPolicyMet,
  passwordFailureSentence,
  passwordRuleResults,
  passwordUnmetSentence,
} from '../../packages/shared/src/password-policy';
import { passwordSchema } from '../../apps/api/src/services/merchant-signup.service';
import { isStrongPassword } from '../../apps/admin/src/lib/onboarding-validation';
import {
  passwordPolicyError,
  validateRegistration,
} from '../../apps/web/src/app/auth/register/validate-registration';

const PASSWORD_RULES = passwordRuleResults('').map(r => r.rule);
const root = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(root, p), 'utf8');

const CASES: Array<[string, string]> = [
  ['Abc123!', 'length'],
  ['abcd123!', 'upper'],
  ['ABCD123!', 'lower'],
  ['Abcdefg!', 'number'],
  ['Abcd1234', 'special'],
];

describe('shared password policy', () => {
  it('keeps the five existing rules (strength is unchanged by this fix)', () => {
    expect(PASSWORD_RULES.map(r => r.id)).toEqual([
      'length',
      'upper',
      'lower',
      'number',
      'special',
    ]);
    expect(isPasswordPolicyMet('Abcd123!')).toBe(true);
    expect(isPasswordPolicyMet('Abcd123')).toBe(false);
  });

  it.each(CASES)(
    '%s fails exactly the %s rule, in the policy, the API schema and the admin check',
    (pw, id) => {
      expect(failedPasswordRules(pw).map(r => r.id)).toEqual([id]);
      const parsed = passwordSchema.safeParse(pw);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.issues.map(i => i.message)).toEqual([
          PASSWORD_RULES.find(r => r.id === id)!.apiMessage,
        ]);
      }
      expect(isStrongPassword(pw)).toBe(false);
    }
  );

  it('the API reports EVERY unmet rule at once (details.password[])', () => {
    const r = z.string().superRefine(addPasswordPolicyIssues).safeParse('abc');
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues).toHaveLength(4);
  });

  it('every rule has an Egyptian-Arabic label and an English one, and the API message maps back to them', () => {
    for (const rule of PASSWORD_RULES) {
      expect(rule.ar).toMatch(/[؀-ۿ]/);
      expect(passwordFailureSentence([rule.apiMessage], 'ar')).toContain(rule.ar);
      expect(passwordFailureSentence([rule.apiMessage], 'en')).toContain(rule.en);
    }
    expect(passwordFailureSentence(['Invalid request data'], 'ar')).toBeNull();
    expect(passwordUnmetSentence('Abcd123!', 'ar')).toBeNull();
  });
});

describe('the 128-character ceiling is ONE shared constant, not a sixth rule', () => {
  const long = (n: number) => `Aa1!${'x'.repeat(n - 4)}`;
  it('128 passes and 129 does not, in the shared check, the admin check and the web register validator', () => {
    expect(PASSWORD_MAX_LENGTH).toBe(128);
    expect(isPasswordAcceptable(long(128))).toBe(true);
    expect(isPasswordAcceptable(long(129))).toBe(false);
    expect(isStrongPassword(long(129))).toBe(false);
    const t = (en: string) => en;
    expect(passwordPolicyError(long(128), t)).toBeNull();
    expect(passwordPolicyError(long(129), t)).toMatch(/128/);
  });
  it('the ceiling is a message, never a rule row: the checklist stays at five', () => {
    expect(passwordRuleResults(long(129))).toHaveLength(5);
    expect(isPasswordPolicyMet(long(129))).toBe(true);
  });
  it('web sign-up refuses 129 with a sentence at submit (no silent maxLength truncation of a pasted password)', () => {
    const t = (en: string) => en;
    expect(validateRegistration({ password: long(129), confirmPassword: long(129) }, t)).toMatch(
      /128/
    );
    expect(validateRegistration({ password: long(128), confirmPassword: long(128) }, t)).toBeNull();
    expect(src('apps/web/src/app/auth/register/RegisterClient.tsx')).toMatch(
      /validateRegistration\(/
    );
  });
});

describe('no second copy of the rule regexes in any client', () => {
  const walk = (dir: string): string[] =>
    readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory())
        return ['node_modules', '.next', 'dist', '__tests__'].includes(e.name) ? [] : walk(rel);
      return /\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) ? [rel] : [];
    });
  it('apps/admin, apps/web and packages/ui carry no password regex', () => {
    const offenders = [
      ...walk('apps/admin/src'),
      ...walk('apps/web/src'),
      ...walk('packages/ui/src'),
    ]
      .filter(f => /\/\[A-Z\]\/|\/\[a-z\]\/|\/\[0-9\]\/|\/\[\^A-Za-z0-9\]\//.test(src(f)))
      .sort();
    expect(offenders).toEqual([]);
  });
  it('the admin checklist is the shared @ebda/ui one (same component the storefront renders)', () => {
    expect(src('apps/admin/src/components/auth/PasswordRules.tsx')).toMatch(/from '@ebda\/ui'/);
    expect(src('apps/web/src/components/PasswordChecklist.tsx')).toMatch(/from '@ebda\/ui'/);
  });
});

describe('every consumer uses the shared policy (no private copy)', () => {
  const consumers = [
    'apps/api/src/routes/auth.routes.ts',
    'apps/api/src/services/merchant-signup.service.ts',
    'apps/accounts/src/password.ts',
    'apps/admin/src/lib/onboarding-validation.ts',
    'apps/web/src/app/auth/register/validate-registration.ts',
    'apps/web/src/app/auth/reset-password/ResetPasswordClient.tsx',
    'apps/web/src/app/account/profile/ProfileClient.tsx',
    'apps/web/src/app/account/settings/SettingsClient.tsx',
  ];
  it.each(consumers)('%s imports the shared module and carries no password regex', file => {
    const text = src(file);
    expect(text).toMatch(
      /password-policy|addPasswordPolicyIssues|isPasswordPolicyMet|passwordUnmetSentence/
    );
    expect(text).not.toMatch(/\/\[A-Z\]\/|\/\[a-z\]\/|\/\[0-9\]\/|\/\[\^A-Za-z0-9\]\//);
  });

  it('every form that sets a password renders the live checklist', () => {
    for (const f of [
      'apps/web/src/app/auth/register/RegisterClient.tsx',
      'apps/web/src/app/auth/reset-password/ResetPasswordClient.tsx',
      'apps/web/src/app/account/profile/ProfileClient.tsx',
      'apps/web/src/app/account/settings/SettingsClient.tsx',
      'apps/admin/src/app/signup/page.tsx',
      'apps/admin/src/app/reset-password/page.tsx',
      'apps/admin/src/app/users/page.tsx',
      'apps/admin/src/app/users/[id]/page.tsx',
      'apps/admin/src/app/stores/new/_components/OwnerStep.tsx',
    ]) {
      expect(src(f), f).toMatch(/PasswordChecklist|PasswordRules/);
    }
  });
  it('the admin forms that set a password check the shared policy, not "8 or more"', () => {
    for (const f of [
      'apps/admin/src/app/users/page.tsx',
      'apps/admin/src/app/users/[id]/page.tsx',
      'apps/admin/src/app/stores/new/page.tsx',
    ]) {
      expect(src(f), f).toMatch(/isStrongPassword\(/);
      expect(src(f), f).not.toMatch(/\.length\s*<\s*8|minLength=\{8\}/);
    }
  });
  it('every API password field uses the shared policy: no bare min(8) is left, and the register field is bounded like accounts (200)', () => {
    for (const f of [
      'apps/api/src/routes/staff.routes.ts',
      'apps/api/src/routes/admin.routes.ts',
      'apps/api/src/routes/auth.routes.ts',
    ]) {
      expect(src(f), f).not.toMatch(/password:\s*z\.string\(\)\.min\(8\)/);
    }
    expect(src('apps/api/src/routes/staff.routes.ts')).toMatch(
      /password: z\.string\(\)\.max\(128\)\.superRefine\(addPasswordPolicyIssues\)/
    );
    expect(
      src('apps/api/src/routes/admin.routes.ts').match(
        /password: z\.string\(\)\.max\(255\)\.superRefine\(addPasswordPolicyIssues\)\.optional\(\)/g
      )
    ).toHaveLength(1);
    // the admin invite body lives in its own module on main (parseAdminInvite)
    expect(src('apps/api/src/lib/admin-invite-schema.ts')).toMatch(
      /password: z\.string\(\)\.max\(255\)\.superRefine\(addPasswordPolicyIssues\)\.optional\(\)/
    );
    expect(src('apps/api/src/routes/auth.routes.ts')).toMatch(
      /password: z\.string\(\)\.max\(200\)\.superRefine\(addPasswordPolicyIssues\)/
    );
    // super-admin store provisioning sets the owner's password: the shared policy and the same 200 ceiling
    expect(src('apps/api/src/routes/admin.routes.ts')).toMatch(
      /ownerPassword: z\.string\(\)\.max\(200\)\.superRefine\(addPasswordPolicyIssues\)\.optional\(\)/
    );
    // change-password is bounded like the other paths (a 1 MB password is a hashing-cost lever)
    expect(src('apps/api/src/routes/auth.routes.ts')).toMatch(
      /newPassword: z\.string\(\)\.max\(200\)\.superRefine\(addPasswordPolicyIssues\)/
    );
  });
});

describe('admin refusal sentence for an unacceptable password', () => {
  it('over 128 characters is a length sentence, a missing row is the requirements sentence', async () => {
    const { passwordRefusalKey } = await import('../../apps/admin/src/lib/onboarding-validation');
    expect(passwordRefusalKey('Aa1!' + 'x'.repeat(125))).toBe('passwordTooLong');
    expect(passwordRefusalKey('short')).toBe('passwordWeak');
    expect(passwordRefusalKey('Aa1!' + 'x'.repeat(124))).toBe('passwordWeak'); // exactly 128: acceptable, never refused
  });

  it('every admin form that refuses a password has the length sentence in English and Arabic', () => {
    for (const locale of ['en', 'ar']) {
      const raw = readFileSync(
        join(__dirname, `../../apps/admin/src/i18n/messages/${locale}.json`),
        'utf8'
      );
      const json = JSON.parse(raw) as Record<string, Record<string, unknown>>;
      const tooLong = (o: unknown): number =>
        o && typeof o === 'object'
          ? Object.entries(o as Record<string, unknown>).reduce(
              (n, [k, v]) => n + (k === 'passwordTooLong' ? 1 : 0) + tooLong(v),
              0
            )
          : 0;
      expect(tooLong(json), locale).toBe(3); // users, users.detail, stores.new.errors
    }
  });
});
