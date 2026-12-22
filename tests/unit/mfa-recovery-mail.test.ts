/**
 * The lost-device cancel mail must REJECT when nothing left the process (MFA-RECOVERY-24H-1222): the identity service starts the 24 h
 * clock only after this call resolves, so "logged and carried on" would start a clock the owner never hears about.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderSignInPage } from '../../apps/accounts/src/sign-in-page';

const h = vi.hoisted(() => ({
  transport: true,
  send: vi.fn(async (_o: Record<string, unknown>) => ({ id: 'm1' })),
}));

vi.mock('@api/config', () => ({
  config: { nodeEnv: 'production', adminUrl: 'https://store.ebda.app' },
}));
vi.mock('@api/services/mail-transport', () => ({
  isMailTransportConfigured: () => h.transport,
  SKIPPED_UNDELIVERABLE_ID: 'skipped-undeliverable',
}));
vi.mock('@api/services/email.service', async () => {
  const actual = await vi.importActual<typeof import('@api/services/email.service')>(
    '@api/services/email.service'
  );
  return { ...actual, EmailService: { sendPlatformRaw: h.send } };
});
vi.mock('@api/lib/logger', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { sendCodeMail, sendNoticeMail } = await import('@api/lib/identity-directory');

/** Shaped like the real one: 32 random bytes, base64url. */
const SECRET = 'Q2x9-fake_secret'.padEnd(43, 'k');

const mail = (
  kind: 'mfa_recovery' | 'mfa_recovery_cancel',
  language: 'en' | 'ar' = 'en',
  code = kind === 'mfa_recovery_cancel' ? SECRET : '123456'
) =>
  sendCodeMail({
    to: 'm@example.com',
    kind,
    code,
    language,
    firstName: 'Mona',
    ttlMinutes: 30,
  });

beforeEach(() => {
  h.transport = true;
  h.send.mockReset();
  h.send.mockResolvedValue({ id: 'm1' });
});

describe('the cancel mail', () => {
  it('resolves once the provider accepted it', async () => {
    await expect(mail('mfa_recovery_cancel')).resolves.toBeUndefined();
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it('rejects when there is no mail transport', async () => {
    h.transport = false;
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow(/no mail transport/);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('rejects when the provider refuses it, and when the address was skipped as undeliverable', async () => {
    h.send.mockRejectedValueOnce(new Error('E_RECIPIENT_SUPPRESSED'));
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow(/SUPPRESSED/);
    h.send.mockResolvedValueOnce({ id: 'skipped-undeliverable' });
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow(/undeliverable/);
  });
});

describe("the cancel mail's button (MFA-CANCEL-LINK-1222)", () => {
  it.each(['en', 'ar'] as const)(
    '%s: it opens the sign-in host with the secret in the fragment only',
    async lang => {
      await mail('mfa_recovery_cancel', lang);
      const html = String(h.send.mock.calls[0][0].html);
      const label = lang === 'en' ? 'Cancel the request' : 'ألغي الطلب';
      expect(html).toContain(`>${label}</a>`);
      const page = renderSignInPage({
        lang,
        product: 'studio',
        returnTo: 'https://store.ebda.app/',
      });
      expect(page).toContain(`>${label}</button>`);
      expect(html.split(SECRET)).toHaveLength(2); // in the one link, nowhere else
    }
  );

  // The rule stays "no link carries a code, a token or the address". The ONE exception is the cancel button: it has to carry its
  // secret, in the fragment (never sent to a server, a Referer header or an access log), and that secret can only cancel.
  it.each(['en', 'ar'] as const)(
    '%s: no other link carries a code, a secret or the address',
    async lang => {
      await mail('mfa_recovery_cancel', lang);
      const html = String(h.send.mock.calls[0][0].html);
      const links = [...html.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
      expect(links).toContain(`https://accounts.ebda.app/login?lang=${lang}`);
      const cancelLink = `https://accounts.ebda.app/login?lang=${lang}#cancel=${SECRET}`;
      expect(links.filter(l => l === cancelLink)).toHaveLength(1);
      for (const l of links.filter(l => l !== cancelLink)) {
        expect(l).not.toMatch(/m(@|%40)example|code=|token=|cancel=|#/);
        expect(l).not.toContain(SECRET);
      }
    }
  );

  it('the secret reaches no log, whether the mail leaves or not', async () => {
    const logger = (await import('@api/lib/logger')).default;
    const lines = [logger.info, logger.warn, logger.error, logger.debug].map(f => vi.mocked(f));
    for (const f of lines) f.mockClear();
    await mail('mfa_recovery_cancel');
    h.send.mockRejectedValueOnce(new Error('E_RECIPIENT_SUPPRESSED'));
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow();
    h.send.mockResolvedValueOnce({ id: 'skipped-undeliverable' });
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow();
    h.transport = false;
    await expect(mail('mfa_recovery_cancel')).rejects.toThrow();
    expect(JSON.stringify(lines.flatMap(f => f.mock.calls))).not.toContain(SECRET);
  });

  it('the mailer takes a long secret for this mail only, and never a short one', async () => {
    await expect(mail('mfa_recovery_cancel', 'en', '123456')).rejects.toThrow(/secret/);
    await expect(mail('mfa_recovery', 'en', SECRET)).rejects.toThrow(/6 digits/);
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe('outside production the captured link is logged with every secret masked', () => {
  it('a code in the URL fragment reaches no log line', async () => {
    const logger = (await import('@api/lib/logger')).default;
    const { config } = await import('@api/config');
    const env = config as unknown as { nodeEnv: string };
    vi.mocked(logger.info).mockClear();
    env.nodeEnv = 'development';
    try {
      await sendCodeMail({
        to: 'm@example.com',
        kind: 'password_reset',
        code: '482913',
        language: 'en',
        firstName: 'Mona',
        ttlMinutes: 15,
      });
    } finally {
      env.nodeEnv = 'production';
    }
    const logged = JSON.stringify(vi.mocked(logger.info).mock.calls);
    expect(logged).toContain('code=[redacted]');
    expect(logged).not.toContain('482913');
  });
});

it.each([
  ['en', 'All passkeys on the account will be removed', 'on devices you still have'],
  ['ar', 'كل مفاتيح المرور على الحساب هتتمسح', 'على أجهزة لسه معاك'],
] as const)(
  '%s: the cancel mail says every passkey goes, also on devices not lost',
  async (lang, all, kept) => {
    await mail('mfa_recovery_cancel', lang);
    const html = String(h.send.mock.calls[0][0].html);
    expect(html).toContain(all);
    expect(html).toContain(kept);
  }
);

it.each([
  ['en', 'two-step', 'authenticator'],
  ['ar', 'التحقق بخطوتين', 'تطبيق المصادقة'],
] as const)(
  '%s: a passkey-only account is told about its passkey, in both mails',
  async (language, twoStep, app) => {
    for (const kind of ['mfa_recovery', 'mfa_recovery_cancel'] as const) {
      h.send.mockClear();
      await sendCodeMail({
        to: 'm@example.com',
        kind,
        code: kind === 'mfa_recovery' ? '123456' : SECRET,
        language,
        firstName: 'Mona',
        ttlMinutes: 30,
        passkeyOnly: true,
      });
      const sent = h.send.mock.calls[0][0];
      const text = `${String(sent.subject)} ${String(sent.html)}`;
      expect(text.toLowerCase()).not.toContain(twoStep);
      expect(text).not.toContain(app);
      if (kind === 'mfa_recovery_cancel') expect(text).toContain(`&passkey=1#cancel=${SECRET}`);
    }
  }
);

it.each([
  ['en', 'all_passkeys_removed', 'All passkeys were removed by the lost-device reset'],
  ['ar', 'all_passkeys_removed', 'كل مفاتيح المرور اتمسحت'],
  ['en', 'passkey_removed', 'A passkey was removed'],
  ['ar', 'passkey_removed', 'مفتاح مرور اتشال'],
] as const)('%s notice %s says how many passkeys went', async (language, change, sentence) => {
  await sendNoticeMail({
    to: 'm@example.com',
    language,
    firstName: 'Mona',
    kind: 'credential_changed',
    change,
  });
  expect(String(h.send.mock.calls[0][0].html)).toContain(sentence);
});

it.each(['mfa_recovery', 'mfa_recovery_cancel'] as const)(
  '%s in Arabic says 24 with Western digits (DIGITS-1)',
  async kind => {
    await mail(kind, 'ar');
    const sent = h.send.mock.calls[0][0];
    const text = `${String(sent.subject)} ${String(sent.html)}`;
    expect(text).toContain('24 ساعة');
    expect(text).not.toMatch(/[٠-٩۰-۹]/);
  }
);
