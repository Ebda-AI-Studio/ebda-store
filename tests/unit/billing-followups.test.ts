/**
 * Billing follow-ups (Rulings EBDA-BILLFU-1..3): the InstaPay QR config, the
 * support contact fallback (never an empty wa.me link), and Ebda's own VAT
 * wired into the ONE subscription charge seam.
 *
 * Mutation checks (run by hand, recorded in the PR body):
 *   V1 toChargeVat: return the enabled shape even when `enabled` is false
 *      -> "OFF adds no VAT" goes red.
 *   V2 subscriptionChargeAmount exclusive: drop `+ vatMinor` from the total
 *      -> "exclusive adds 14%" goes red.
 *   V3 subscriptionChargeAmount inclusive: add the VAT on top
 *      -> "inclusive does not change the total" goes red.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BRAND, DEFAULT_PLATFORM_VAT, trialEndText, type PlatformVat } from '@ebda/shared';

const h = vi.hoisted(() => ({ getPlatformVat: vi.fn() }));
vi.mock('@api/services/platform-vat.service', () => ({ getPlatformVat: h.getPlatformVat }));

const { chargeFor, ledgerVat, resolvePlatformVat, toChargeVat, vatOfPaidAmount } =
  await import('@api/services/billing/charge-amount');
const { instapayQrUrl, supportContact, supportEmail } =
  await import('@api/services/billing/manual-config');
const { subscriptionBillingTemplate } =
  await import('@api/services/email-templates/subscription-billing');

const ON = (mode: 'exclusive' | 'inclusive'): PlatformVat => ({
  enabled: true,
  rate: 14,
  mode,
  trn: '123456789',
  legalName: 'Ebda AI Studio',
});

beforeEach(() => h.getPlatformVat.mockReset());

describe('Ebda VAT on subscription charges (one seam, read per charge)', () => {
  it('OFF (the default): total equals the plan price exactly, no VAT line', async () => {
    h.getPlatformVat.mockResolvedValue({ ...DEFAULT_PLATFORM_VAT });
    const c = await chargeFor(349000);
    expect(c).toEqual({ totalMinor: 349000, netMinor: 349000, vatMinor: 0, vat: null });
    expect(ledgerVat(c)).toEqual({ vatMinor: 0, vat: null });
  });
  it('OFF with a stored rate/TRN still adds nothing (enabled is the only switch)', async () => {
    h.getPlatformVat.mockResolvedValue({ ...ON('exclusive'), enabled: false });
    expect((await chargeFor(349000)).totalMinor).toBe(349000);
    expect((await resolvePlatformVat()).enabled).toBe(false);
  });
  it('exclusive adds 14% on top and records the split + Ebda TRN/legal name', async () => {
    h.getPlatformVat.mockResolvedValue(ON('exclusive'));
    const c = await chargeFor(349000);
    expect(c.totalMinor).toBe(397860);
    expect(ledgerVat(c)).toEqual({
      vatMinor: 48860,
      vat: {
        netMinor: 349000,
        vatMinor: 48860,
        rateBps: 1400,
        mode: 'exclusive',
        trn: '123456789',
        legalName: 'Ebda AI Studio',
      },
    });
  });
  it('inclusive does not change the total; VAT is carved out of it', async () => {
    h.getPlatformVat.mockResolvedValue(ON('inclusive'));
    const c = await chargeFor(349000);
    expect(c.totalMinor).toBe(349000);
    expect(c.netMinor + c.vatMinor).toBe(349000);
    expect(c.vatMinor).toBe(42860);
  });
  it('reads the setting on every charge (never cached: it decides money)', async () => {
    h.getPlatformVat.mockResolvedValueOnce({ ...DEFAULT_PLATFORM_VAT });
    h.getPlatformVat.mockResolvedValueOnce(ON('exclusive'));
    expect((await chargeFor(100000)).totalMinor).toBe(100000);
    expect((await chargeFor(100000)).totalMinor).toBe(114000);
  });
  it('a fractional rate converts to basis points exactly', () => {
    expect(toChargeVat({ ...ON('exclusive'), rate: 2.5 }).rateBps).toBe(250);
  });
  it('a recorded manual payment is the gross: VAT carved out in either mode, none when OFF', () => {
    const ex = toChargeVat(ON('exclusive'));
    expect(vatOfPaidAmount(397860, ex)).toMatchObject({ totalMinor: 397860, vatMinor: 48860 });
    expect(vatOfPaidAmount(397860, toChargeVat(DEFAULT_PLATFORM_VAT)).vatMinor).toBe(0);
  });
});

describe('InstaPay QR config', () => {
  it('unset, http or junk -> null (no QR, never a broken image)', () => {
    expect(instapayQrUrl({})).toBeNull();
    expect(instapayQrUrl({ EBDA_INSTAPAY_QR_URL: '   ' })).toBeNull();
    expect(instapayQrUrl({ EBDA_INSTAPAY_QR_URL: 'http://media.ebda.app/q.jpg' })).toBeNull();
    expect(instapayQrUrl({ EBDA_INSTAPAY_QR_URL: 'javascript:alert(1)' })).toBeNull();
    expect(instapayQrUrl({ EBDA_INSTAPAY_QR_URL: 'not a url' })).toBeNull();
  });
  it('an https URL is returned as is', () => {
    expect(
      instapayQrUrl({ EBDA_INSTAPAY_QR_URL: 'https://media.ebda.app/platform/instapay-qr.jpg' })
    ).toBe('https://media.ebda.app/platform/instapay-qr.jpg');
  });
});

describe('support contact (no WhatsApp number yet)', () => {
  it('BRAND support email is the address that actually receives mail', () => {
    expect(BRAND.supportEmail).toBe('ahlan@ebda.app');
  });
  it('EBDA_SUPPORT_EMAIL overrides; unset or malformed falls back to BRAND', () => {
    expect(supportEmail({})).toBe('ahlan@ebda.app');
    expect(supportEmail({ EBDA_SUPPORT_EMAIL: 'nope' })).toBe('ahlan@ebda.app');
    expect(supportEmail({ EBDA_SUPPORT_EMAIL: ' billing@ebda.app ' })).toBe('billing@ebda.app');
  });
  it('WhatsApp unset: no wa.me link, a mailto instead', () => {
    expect(supportContact('Shop', {})).toEqual({
      whatsappUrl: null,
      email: 'ahlan@ebda.app',
      mailto: 'mailto:ahlan@ebda.app?subject=Shop',
    });
  });
  it('WhatsApp set: the wa.me link, and the email is still there', () => {
    const c = supportContact(undefined, { EBDA_SUPPORT_WHATSAPP: '01012345678' });
    expect(c.whatsappUrl).toBe('https://wa.me/201012345678');
    expect(c.email).toBe('ahlan@ebda.app');
  });
});

describe('billing notice email', () => {
  const base = {
    storeName: 'Amelia',
    planName: 'Growth',
    amountMinor: 349000,
    billingUrl: 'https://store.ebda.app/stores/s1/billing',
    dueOn: '2026-11-20',
    daysLeft: 3,
    method: 'instapay' as const,
    instapayHandle: 'voidengineer911@instapay',
    paymentReference: 'EBD-7K2Q',
  };
  for (const lang of ['en', 'ar'] as const) {
    it.each(['payment_confirmed', 'payment_rejected'] as const)(
      'review notice names the full company (%s)',
      kind => {
        const html = subscriptionBillingTemplate[lang]({
          ...base,
          kind,
          reason: 'receipt mismatch',
        });
        expect(html).toContain(
          lang === 'ar' ? BRAND.company.shortNameAr : BRAND.company.shortNameEn
        );
        expect(html).not.toMatch(/The Ebda team|فريق ابدأ راجع/);
      }
    );

    for (const kind of ['payment_due', 'store_suspended'] as const) {
      it(`${kind} (${lang}): no WhatsApp -> mailto, never an empty wa.me link`, () => {
        const html = subscriptionBillingTemplate[lang]({
          ...base,
          kind,
          whatsappUrl: null,
          supportEmail: 'ahlan@ebda.app',
        });
        expect(html).toContain('mailto:ahlan@ebda.app');
        expect(html).not.toContain('wa.me');
      });
    }
    it(`payment_due (${lang}): in the trial it says when the trial ends, and what is due; a renewal keeps its words`, () => {
      const d = { ...base, kind: 'payment_due' as const, dueOn: '2026-12-20', daysLeft: 3 };
      const [subject, days] =
        lang === 'ar'
          ? ['Amelia: التجربة بتخلص بعد 3 أيام', 'بكرة']
          : ['Amelia: your trial ends in 3 days', 'tomorrow'];
      const trialEndsAt = new Date('2026-12-20T10:00:00.000Z');
      const trial = { ...d, trial: { method: 'instapay' as const, trialEndsAt } };
      expect(subscriptionBillingTemplate.subject[lang](trial)).toBe(subject);
      expect(subscriptionBillingTemplate.subject[lang]({ ...trial, daysLeft: 1 })).toContain(days);
      expect(subscriptionBillingTemplate[lang](d)).not.toMatch(/trial|التجربة/);
      expect(subscriptionBillingTemplate.subject[lang](d)).not.toMatch(/trial|التجربة/);
      const html = subscriptionBillingTemplate[lang](trial);
      expect(html).toContain(trialEndText(trial.trial, lang));
      for (const kept of ['3,490', base.instapayHandle, base.paymentReference])
        expect(html).toContain(kept);
      expect(html.match(/class="button"/g)).toHaveLength(1);
    });
    it(`payment_due (${lang}): a trial without a chosen way to pay: choose one, and never a word about a card or an amount`, () => {
      const html = subscriptionBillingTemplate[lang]({
        ...base,
        kind: 'payment_due',
        method: 'card', // what the reminder falls back to
        trial: { method: 'none', trialEndsAt: new Date('2026-12-20T10:00:00.000Z') },
        vat: { netMinor: 306140, vatMinor: 42860, rateBps: 1400, trn: null, legalName: null },
      });
      for (const part of lang === 'ar'
        ? ['20 ديسمبر 2026', 'لازم تختار طريقة دفع', 'هيقف', 'محفوظة', 'اختار طريقة الدفع</a>']
        : [
            '20 December 2026',
            'Choose how to pay for',
            'pauses',
            'are kept',
            'Choose how to pay</a>',
          ])
        expect(html).toContain(part);
      expect(html).not.toMatch(/card|charge|كارت|بطاقت|خصم|3,490|VAT|ضريبة/);
    });
    it(`payment_due (${lang}): VAT OFF -> no VAT wording; ON -> VAT line with TRN`, () => {
      const off = subscriptionBillingTemplate[lang]({ ...base, kind: 'payment_due', vat: null });
      expect(off).not.toMatch(/VAT|ضريبة/);
      const on = subscriptionBillingTemplate[lang]({
        ...base,
        kind: 'payment_due',
        amountMinor: 397860,
        vat: {
          netMinor: 349000,
          vatMinor: 48860,
          rateBps: 1400,
          trn: '123456789',
          legalName: 'Ebda AI Studio',
        },
      });
      expect(on).toMatch(lang === 'en' ? /includes VAT 14%/ : /ضريبة القيمة المضافة 14%/);
      expect(on).toContain('123456789');
      expect(on).toContain('Ebda AI Studio');
    });
  }
});
