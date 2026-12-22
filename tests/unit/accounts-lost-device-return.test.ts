/**
 * The lost-device screens of accounts.ebda.app in a real DOM (MFA-RECOVERY-24H-1222): an owner who left the page signs in again in a
 * fresh page load and lands on the approved wait screen, where they can finish or cancel. The routes themselves are proven on
 * workerd in apps/accounts/test/mfa-recovery.test.ts; workerd has no DOM, so the page's script is driven here.
 */
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { renderSignInPage, SIGN_IN_JS } from '../../apps/accounts/src/sign-in-page';

type Answer = { status: number; body: unknown };
const ok = (data: unknown, status = 200): Answer => ({ status, body: { success: true, data } });
const no = (status: number, code: string): Answer => ({
  status,
  body: { success: false, error: { code } },
});

/** A fresh page load; `answers` maps a path to what the service replies. */
function load(answers: Record<string, Answer>, lang: 'en' | 'ar' = 'en', hash = '') {
  const html = renderSignInPage({
    lang,
    product: 'store',
    returnTo: 'https://store.ebda.app/',
  });
  // 'outside-only' runs no script tag of the page: only the eval below
  const { window } = new JSDOM(html, {
    url: `https://accounts.ebda.app/login${hash}`,
    runScripts: 'outside-only',
  });
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  Object.assign(window, {
    fetch: async (path: string, init: { body: string }) => {
      sent.push({ path, body: JSON.parse(init.body) });
      const a = answers[path];
      if (!a) throw new Error(`unexpected call: ${path}`);
      return { ok: a.status < 300, status: a.status, json: async () => a.body };
    },
  });
  window.eval(SIGN_IN_JS);
  const $ = (id: string) => window.document.getElementById(id) as HTMLInputElement;
  const tick = () => new Promise(r => setTimeout(r, 0));
  const submit = async (id: string) => {
    $(id).dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
    await tick();
    await tick();
  };
  const click = async (id: string) => {
    $(id).click();
    await tick();
    await tick();
  };
  const phase = () =>
    $('step-recovery').hidden
      ? null
      : window.document
          .querySelector('#step-recovery [data-phase]:not([hidden])')!
          .getAttribute('data-phase');
  const lost = async () => {
    $('email').value = 'owner@example.com';
    $('password').value = 'pw';
    await submit('password-form');
    await click('mfa-lost');
    await submit('rec-start-form');
  };
  return {
    $,
    sent,
    submit,
    click,
    phase,
    lost,
    url: () => window.location.href,
    doc: window.document,
  };
}

const LOGIN = ok({ mfaRequired: true, challenge: 'the-challenge' });
const AT = '2026-12-24T10:00:00.000Z';
const WAITING = ok({ status: 'waiting', recovery: 'the-token', eligibleAt: AT }, 202);

describe('coming back to a waiting recovery in a fresh page load', () => {
  it('opens the wait screen with its date, and finishing sends the token and the typed code', async () => {
    const p = load({
      '/login': LOGIN,
      '/mfa/recovery/start': WAITING,
      '/mfa/recovery/complete': ok({ reset: true }),
    });
    await p.lost();
    expect(p.phase()).toBe('wait');
    expect(p.$('rec-at').textContent).not.toBe('');
    p.$('rec-code2').value = '123456';
    await p.submit('rec-finish-form');
    expect(p.phase()).toBe('done');
    expect(p.sent.slice(1)).toEqual([
      { path: '/mfa/recovery/start', body: { challenge: 'the-challenge' } },
      { path: '/mfa/recovery/complete', body: { recovery: 'the-token', code: '123456' } },
    ]);
  });
});

describe('a passkey account opens the reset from the password step (PASSKEY-RECOVERY-1222)', () => {
  const PASSKEY = ok({ secondFactorRequired: true, challenge: 'the-challenge' });
  const signIn = async (p: ReturnType<typeof load>) => {
    p.$('email').value = 'owner@example.com';
    p.$('password').value = 'pw';
    await p.submit('password-form');
  };

  it('shows the way, sends the challenge, and back returns to the password step', async () => {
    const p = load({ '/login': PASSKEY, '/mfa/recovery/start': WAITING });
    expect(p.$('pk-lost-row').hidden).toBe(true);
    await signIn(p);
    expect(p.$('pk-lost-row').hidden).toBe(false);
    await p.click('pk-lost');
    expect(p.$('step-password').hidden).toBe(true);
    expect(p.$('step-mfa').hidden).toBe(true);
    await p.click('rec-back');
    expect(p.$('step-password').hidden).toBe(false);
    expect(p.$('step-mfa').hidden).toBe(true);
    await p.click('pk-lost');
    await p.submit('rec-start-form');
    expect(p.phase()).toBe('wait');
    expect(p.sent.at(-1)).toEqual({
      path: '/mfa/recovery/start',
      body: { challenge: 'the-challenge' },
    });
  });

  it('speaks of the passkey, not of two-step sign-in; the app account keeps its own words', async () => {
    const screens = (p: ReturnType<typeof load>) =>
      [...p.doc.querySelectorAll('#step-recovery [data-passkey]')]
        .map(e => e.textContent)
        .join(' ');
    const pk = load({ '/login': PASSKEY });
    await signIn(pk);
    await pk.click('pk-lost');
    expect(screens(pk)).not.toContain('two-step');
    expect(screens(pk)).not.toContain('Two-step');
    expect(screens(pk)).toContain('Remove the passkeys');
    expect(pk.doc.querySelector<HTMLElement>('[data-app-only]')!.hidden).toBe(true);

    const app = load({ '/login': LOGIN, '/mfa/recovery/start': WAITING });
    await app.lost();
    expect(screens(app)).toContain('Turn off two-step sign-in');
    expect(app.doc.querySelector<HTMLElement>('[data-app-only]')!.hidden).toBe(false);
  });

  it('the cancel link of a passkey account says the passkeys stay', async () => {
    const hash = `#cancel=${'k'.repeat(43)}`;
    const html = (search: string) => {
      const p = load({}, 'en', `${search}${hash}`);
      return p.doc.querySelector('[data-phase="link"] p')!.textContent;
    };
    expect(html('?lang=en&passkey=1')).toBe('Your passkeys stay as they are.');
    expect(html('?lang=en')).toBe('Two-step sign-in stays on.');
  });

  it('after finishing, back is a clean password step: no old error, no old way in', async () => {
    const p = load({
      '/login': PASSKEY,
      '/mfa/recovery/start': WAITING,
      '/mfa/recovery/complete': ok({ reset: true }),
    });
    await signIn(p);
    await p.click('pk-lost');
    await p.submit('rec-start-form');
    p.$('rec-code2').value = '123456';
    await p.submit('rec-finish-form');
    expect(p.phase()).toBe('done');
    await p.click('rec-back');
    expect(p.$('step-password').hidden).toBe(false);
    expect(p.$('step-mfa').hidden).toBe(true);
    expect(p.$('pk-lost-row').hidden).toBe(true);
    expect(p.$('error').hidden).toBe(true);
  });

  it('a platform admin, given no challenge, is offered none', async () => {
    const p = load({ '/login': ok({ secondFactorRequired: true }) });
    await signIn(p);
    expect(p.$('pk-lost-row').hidden).toBe(true);
    expect(p.$('error').hidden).toBe(false);
  });
});

describe("the cancel mail's button (MFA-CANCEL-LINK-1222)", () => {
  const SECRET = 'Q2x9-fake_secret'.padEnd(43, 'k');
  const HASH = `#cancel=${SECRET}`;

  // one unclosed <div> would nest the later screens inside a hidden one: a blank page after a real cancel
  it('every screen of the step sits directly inside it, none inside another', () => {
    const { doc } = load({});
    const screens = [...doc.querySelectorAll('[data-phase]')];
    expect(screens.map(s => s.getAttribute('data-phase'))).toEqual(
      expect.arrayContaining(['link', 'dead', 'done', 'cancelled'])
    );
    for (const s of screens) expect(s.parentElement!.id).toBe('step-recovery');
  });

  it('opening the link only asks: nothing is sent, and the secret leaves the address bar', async () => {
    const p = load({}, 'en', HASH);
    expect(p.phase()).toBe('link');
    expect(p.sent).toEqual([]);
    expect(p.url()).not.toContain(SECRET);
  });

  it('its button sends the secret, once pressed, and shows the cancelled screen', async () => {
    const p = load({ '/mfa/recovery/cancel': ok({ cancelled: true }) }, 'en', HASH);
    await p.submit('rec-link-form');
    expect(p.phase()).toBe('cancelled');
    expect(p.sent).toEqual([{ path: '/mfa/recovery/cancel', body: { secret: SECRET } }]);
    await p.click('rec-back');
    expect(p.$('step-password').hidden).toBe(false);
    expect(p.$('step-mfa').hidden).toBe(true);
  });

  it('a used or old link says it no longer works', async () => {
    const p = load({ '/mfa/recovery/cancel': no(400, 'INVALID_LINK') }, 'ar', HASH);
    await p.submit('rec-link-form');
    expect(p.phase()).toBe('dead');
  });
});

describe('a first request', () => {
  it('still goes code, then wait', async () => {
    const p = load({
      '/login': LOGIN,
      '/mfa/recovery/start': ok({ status: 'sent_if_eligible', recovery: 'the-token' }, 202),
      '/mfa/recovery/confirm': ok({ scheduled: true, eligibleAt: AT }),
    });
    await p.lost();
    expect(p.phase()).toBe('code');
    p.$('rec-code').value = '123456';
    await p.submit('rec-confirm-form');
    expect(p.phase()).toBe('wait');
    expect(p.$('rec-code2').value).toBe('123456');
  });

  it('goes back to asking for a code, with the error shown, when the owner could not be told', async () => {
    const p = load({
      '/login': LOGIN,
      '/mfa/recovery/start': ok({ status: 'sent_if_eligible', recovery: 'the-token' }, 202),
      '/mfa/recovery/confirm': no(503, 'TRY_AGAIN_LATER'),
    });
    await p.lost();
    p.$('rec-code').value = '123456';
    await p.submit('rec-confirm-form');
    expect(p.phase()).toBe('start');
    expect(p.$('rec-error').hidden).toBe(false);
  });

  it('shows the Arabic date with Western digits (DIGITS-1)', async () => {
    const p = load({ '/login': LOGIN, '/mfa/recovery/start': WAITING }, 'ar');
    await p.lost();
    expect(p.$('rec-at').textContent).toMatch(/2026/);
    expect(p.$('rec-at').textContent).not.toMatch(/[٠-٩]/);
  });

  it('returns to the password step when the sign-in behind it ran out', async () => {
    const p = load({ '/login': LOGIN, '/mfa/recovery/start': no(401, 'INVALID_CHALLENGE') });
    await p.lost();
    expect(p.phase()).toBeNull();
    expect(p.$('step-password').hidden).toBe(false);
    expect(p.$('error').hidden).toBe(false);
    expect(p.$('error').textContent).toBe('Your sign-in has expired. Please sign in again.');
  });
});
