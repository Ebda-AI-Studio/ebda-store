// @vitest-environment jsdom
/**
 * #2162: a throttled (or unreachable) verification is NOT an invalid link —
 * it must not say "Invalid Link" and must offer to retry the same token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup, fireEvent, screen, act } from '@testing-library/react';

const lang = { language: 'en' as 'en' | 'ar' };
vi.mock('../../../contexts/LanguageContext', () => ({
  useLanguage: () => ({
    language: lang.language,
    isRtl: lang.language === 'ar',
    t: (en: string, ar: string) => (lang.language === 'ar' ? ar : en),
  }),
}));
const resend = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('../../../lib/api', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  api: { resendVerification: resend.post },
}));
vi.mock('../../../contexts/StoreContext', () => ({
  useStore: () => ({ store: { id: 'store-1' } }),
  useStoreUrl: () => (p: string) => p,
}));
vi.mock('../../../components', () => ({
  MinimalChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import VerifyEmailClient from './VerifyEmailClient';
import { resetEmailedTokenState } from '../../../lib/emailed-token';

function jsonRes(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

const ORIGINAL_FETCH = globalThis.fetch;
beforeEach(() => {
  lang.language = 'en';
  window.history.replaceState({}, '', '/auth/verify-email?token=tok123');
});
afterEach(() => {
  cleanup();
  resetEmailedTokenState();
  globalThis.fetch = ORIGINAL_FETCH;
});

async function mount() {
  await act(async () => {
    render(<VerifyEmailClient />);
  });
}

describe('VerifyEmailClient after a successful verification', () => {
  it('a refresh or a language switch that loads the page again shows "Email Verified!", not "Invalid Link"', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonRes(200, { success: true, data: {} })) as never;
    await mount();
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    cleanup();
    // the page loads again: a clean address bar, no token, a fresh module state (a real reload)
    resetEmailedTokenState();
    window.history.replaceState(window.history.state, '', '/auth/verify-email'); // a real refresh keeps this entry's state
    globalThis.fetch = vi.fn() as never;
    await mount();
    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('a visit with no token and no earlier success still says the link is missing', async () => {
    window.history.replaceState({}, '', '/auth/verify-email');
    await mount();
    expect(screen.getByText('Invalid Link')).toBeTruthy();
  });
});

describe('VerifyEmailClient', () => {
  it('rate-limited: no "Invalid Link", and Try again re-posts the same token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } })
      )
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByText('Too many attempts')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: 'tok123' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('rate-limited in Arabic renders the Arabic heading', async () => {
    lang.language = 'ar';
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      ) as never;

    await mount();

    expect(screen.getByText('محاولات كتير')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'جرّب تاني' })).toBeTruthy();
  });

  it('a network failure is retryable too, not an invalid link', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as never;

    await mount();

    expect(screen.queryByText('Invalid Link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('the mailed link carries the token in the #fragment: it verifies and the address bar is clean at once', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email#token=frag456');
    const fetchMock = vi.fn().mockResolvedValue(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'frag456' });
    expect(window.location.href).not.toContain('frag456');
    expect(window.location.hash).toBe('');
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('a link mailed BEFORE the move (?token=) still verifies until it expires, and leaves the address bar at once', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email?token=old789');
    const fetchMock = vi.fn().mockResolvedValue(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: 'old789' });
    expect(window.location.search).toBe('');
    expect(window.location.href).not.toContain('old789');
  });

  it('Try again after a throttle posts the same token although the address bar is already clean', async () => {
    window.history.replaceState({}, '', '/en/auth/verify-email#token=again1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      )
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;

    await mount();
    expect(window.location.href).not.toContain('again1');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: 'again1' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('a genuinely invalid token still says Invalid Link, with no retry', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID', message: 'Invalid' } })
      ) as never;

    await mount();

    expect(screen.getByText('Invalid Link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});

describe('a reload loses the link: the copy says to open the email again', () => {
  const throttled = () =>
    vi
      .fn()
      .mockResolvedValue(
        jsonRes(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x' } })
      ) as never;

  it.each([
    ['en', /open the link from your email again/],
    ['ar', /افتح الرابط من الإيميل تاني/],
  ] as const)('wait-and-retry in %s', async (language, text) => {
    lang.language = language;
    globalThis.fetch = throttled();
    await mount();
    expect(screen.getByRole('status').textContent).toMatch(text);
  });

  it.each([
    ['en', /Open the link from your email again/],
    ['ar', /افتح الرابط من الإيميل تاني/],
  ] as const)('no token in %s', async (language, text) => {
    lang.language = language;
    window.history.replaceState({}, '', '/auth/verify-email');
    await mount();
    expect(screen.getByText(text)).toBeTruthy();
  });
});

describe('VerifyEmailClient: the answer follows the language switch (review point 1 of #1532)', () => {
  it('an expired link read in English shows Arabic after the switch, in place', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(410, { success: false, error: { code: 'TOKEN_EXPIRED' } })
      ) as never;
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<VerifyEmailClient />);
    });
    expect(
      screen.getByText('This verification link has expired. Please request a new one.')
    ).toBeTruthy();
    lang.language = 'ar';
    await act(async () => view.rerender(<VerifyEmailClient />));
    expect(screen.getByText('رابط التأكيد ده انتهى. اطلب رابط جديد.')).toBeTruthy();
    expect(screen.queryByText(/This verification link has expired/)).toBeNull();
  });

  it('an invalid link and a missing token follow the switch too', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } })
      ) as never;
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<VerifyEmailClient />);
    });
    expect(screen.getByText('The verification link is invalid or has expired.')).toBeTruthy();
    lang.language = 'ar';
    await act(async () => view.rerender(<VerifyEmailClient />));
    expect(screen.getByText('رابط التأكيد مش صالح أو انتهى.')).toBeTruthy();
    cleanup();
    resetEmailedTokenState();
    lang.language = 'en';
    window.history.replaceState({}, '', '/auth/verify-email');
    await act(async () => {
      view = render(<VerifyEmailClient />);
    });
    expect(screen.getByText(/No verification token was found/)).toBeTruthy();
    lang.language = 'ar';
    await act(async () => view.rerender(<VerifyEmailClient />));
    expect(screen.getByText('مفيش رمز تأكيد. افتح الرابط من الإيميل تاني.')).toBeTruthy();
  });
});

describe('VerifyEmailClient: a new link opened in the same tab (review point 2 of #1532)', () => {
  it('a hashchange to a new #token= is taken, verified, and the bar is cleaned', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }))
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} })) as never;
    await mount();
    expect(screen.getByText('Invalid Link')).toBeTruthy();
    // the shopper pastes a fresh link into the same tab: same page, only the fragment differs (no page load)
    window.history.replaceState({}, '', '/auth/verify-email#token=fresh456');
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    const calls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls;
    expect(JSON.parse(calls[1][1].body)).toEqual({ token: 'fresh456' });
    expect(window.location.hash).toBe('');
    expect(window.location.href).not.toContain('fresh456');
  });

  it('a hashchange with no token in it does nothing, and the listener is removed on unmount', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonRes(200, { success: true, data: {} })) as never;
    await mount();
    const before = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length;
    window.history.replaceState(window.history.state, '', '/auth/verify-email#section');
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);
    cleanup();
    window.history.replaceState({}, '', '/auth/verify-email#token=after-unmount');
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);
  });
});

describe('VerifyEmailClient: overlapping answers (review of #1538)', () => {
  /** A request the test answers by hand, in whatever order it likes. */
  function pending() {
    let resolve!: (r: Response) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<Response>((r, j) => {
      resolve = r;
      reject = j;
    });
    return { promise, resolve, reject };
  }
  async function pasteLink(token: string) {
    window.history.replaceState({}, '', `/auth/verify-email#token=${token}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
  }

  it('the new link succeeds, then the old link is refused: the page keeps "Email Verified!"', async () => {
    const a = pending();
    const b = pending();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise) as never;
    await mount(); // link A (tok123) is in flight
    await pasteLink('linkB');
    await act(async () => b.resolve(jsonRes(200, { success: true, data: {} })));
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    await act(async () =>
      a.resolve(jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }))
    );
    expect(screen.getByText('Email Verified!')).toBeTruthy();
    expect(screen.queryByText('Invalid Link')).toBeNull();
  });

  it('the old link is refused first, then the new link is throttled: Try again posts the NEW token', async () => {
    const a = pending();
    const b = pending();
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise)
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;
    await mount();
    await pasteLink('linkB');
    await act(async () =>
      a.resolve(jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }))
    );
    expect(screen.queryByText('Invalid Link')).toBeNull(); // the old answer is not shown while the new one is awaited
    await act(async () =>
      b.resolve(jsonRes(429, { success: false, error: { code: 'RATE_LIMITED' } }))
    );
    expect(screen.getByText('Too many attempts')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByText('Try again'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ token: 'linkB' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });

  it('keeps the newer link refusal when a previous link succeeds late', async () => {
    const a = pending();
    const b = pending();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise) as never;
    await mount();
    await pasteLink('linkB');
    await act(async () =>
      b.resolve(jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }))
    );
    expect(screen.getByText('Invalid Link')).toBeTruthy();
    await act(async () => a.resolve(jsonRes(200, { success: true, data: {} })));
    expect(screen.queryByText('Email Verified!')).toBeNull();
    expect(screen.getByText('Invalid Link')).toBeTruthy();
  });

  it('does not show a previous success while waiting for a newer link', async () => {
    const a = pending();
    const b = pending();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise) as never;
    await mount();
    await pasteLink('linkB');
    await act(async () => a.resolve(jsonRes(200, { success: true, data: {} })));
    expect(screen.queryByText('Email Verified!')).toBeNull();
  });

  it.each([
    [
      'throttled',
      () => jsonRes(429, { success: false, error: { code: 'RATE_LIMITED' } }),
      'Too many attempts',
    ],
    [
      'refused',
      () => jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }),
      'Invalid Link',
    ],
    [
      'a 5xx',
      () => jsonRes(503, { success: false, error: { code: 'UNAVAILABLE' } }),
      "We couldn't verify right now",
    ],
  ])(
    'shows the newer link result when it returns %s after an old success',
    async (_l, answer, message) => {
      const a = pending();
      const b = pending();
      globalThis.fetch = vi
        .fn()
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise) as never;
      await mount();
      await pasteLink('linkB');
      await act(async () => a.resolve(jsonRes(200, { success: true, data: {} })));
      await act(async () => b.resolve(answer()));
      expect(screen.queryByText('Email Verified!')).toBeNull();
      expect(screen.getByText(message)).toBeTruthy();
    }
  );

  it('offers retry when the newer link fails on the network after an old success', async () => {
    const a = pending();
    const b = pending();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise) as never;
    await mount();
    await pasteLink('linkB');
    await act(async () => a.resolve(jsonRes(200, { success: true, data: {} })));
    await act(async () => b.reject(new TypeError('Failed to fetch')));
    expect(screen.queryByText('Email Verified!')).toBeNull();
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('ignores a late refusal from an older link', async () => {
    const a = pending();
    const b = pending();
    globalThis.fetch = vi
      .fn()
      .mockReturnValueOnce(a.promise)
      .mockReturnValueOnce(b.promise) as never;
    await mount();
    await pasteLink('linkB');
    await act(async () =>
      a.resolve(jsonRes(400, { success: false, error: { code: 'TOKEN_INVALID' } }))
    );
    expect(screen.queryByText('Invalid Link')).toBeNull();
  });
});

describe('a missing, invalid or expired link offers "Send a new link"', () => {
  async function mountError(code: string | null) {
    window.history.replaceState(
      {},
      '',
      code ? '/auth/verify-email?token=tok' : '/auth/verify-email'
    );
    if (code)
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonRes(400, { success: false, error: { code } })) as never;
    await mount();
  }
  const ask = async (email = 'a@b.co') => {
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: email } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send a new link' }));
    });
  };

  beforeEach(() => resend.post.mockReset());

  it.each([
    ['missing', null],
    ['invalid', 'TOKEN_INVALID'],
    ['expired', 'TOKEN_EXPIRED'],
  ])('%s link: an email field and the button, one neutral answer', async (_n, code) => {
    resend.post.mockResolvedValue({ success: true, data: {} });
    await mountError(code);
    await ask();
    expect(resend.post).toHaveBeenCalledWith('a@b.co', 'store-1');
    expect((await screen.findByRole('status')).textContent).toMatch(
      /If this email needs verifying/
    );
    // the same sentence for any address: it never says whether the account exists
    expect(screen.queryByText(/no account|not found/i)).toBeNull();
  });

  it('the answer to a send makes no claim about whether an account exists', async () => {
    resend.post.mockResolvedValue({ success: true, data: { message: 'x' } });
    await mountError('TOKEN_INVALID');
    await ask('nobody@nowhere.co');
    expect((await screen.findByRole('status')).textContent).toMatch(
      /If this email needs verifying/
    );
  });

  it("a 429 from the route's own limiter has a plain sentence", async () => {
    resend.post.mockResolvedValue({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests' },
    });
    await mountError('TOKEN_INVALID');
    await ask();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Too many requests. Please wait a few minutes, then try again.'
    );
    expect(screen.queryByText('Too many requests')).toBeNull();
  });

  it('no double send while one request is in flight', async () => {
    let done!: (v: unknown) => void;
    resend.post.mockReturnValue(new Promise(r => (done = r)));
    await mountError('TOKEN_INVALID');
    const button = screen.getByRole('button', { name: 'Send a new link' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'a@b.co' } });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(resend.post).toHaveBeenCalledTimes(1);
    await act(async () => done({ success: true, data: {} }));
  });

  it('in Arabic: the button and the answer', async () => {
    lang.language = 'ar';
    resend.post.mockResolvedValue({ success: true, data: {} });
    await mountError('TOKEN_INVALID');
    fireEvent.change(screen.getByLabelText('البريد الإلكتروني'), { target: { value: 'a@b.co' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'ابعتلي رابط جديد' }));
    });
    expect((await screen.findByRole('status')).textContent).toMatch(/بعتنالك رابط جديد/);
  });
});

describe('VerifyEmailClient: verification results belong to the submitted link', () => {
  it('keeps the newer retry token after an older request resolves across a remount', async () => {
    let resolvePrevious!: (response: Response) => void;
    const previous = new Promise<Response>(resolve => {
      resolvePrevious = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(previous)
      .mockResolvedValueOnce(jsonRes(429, { success: false, error: { code: 'RATE_LIMITED' } }))
      .mockResolvedValueOnce(jsonRes(200, { success: true, data: {} }));
    globalThis.fetch = fetchMock as never;
    await mount();
    cleanup();
    window.history.replaceState({}, '', '/auth/verify-email#token=linkB');
    await act(async () => {
      render(<VerifyEmailClient />);
    });
    expect(screen.getByText('Try again')).toBeTruthy();
    await act(async () => resolvePrevious(jsonRes(200, { success: true, data: {} })));
    await act(async () => fireEvent.click(screen.getByText('Try again')));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ token: 'linkB' });
    expect(screen.getByText('Email Verified!')).toBeTruthy();
  });
  it.each([false, true])(
    'shows the new link retry after a verified reload (reuse history state: %s)',
    async reuseState => {
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(jsonRes(200, { success: true, data: {} })) as never;
      await mount();
      expect(screen.getByText('Email Verified!')).toBeTruthy();
      cleanup();
      // a real reload: fresh module state, the history entry keeps its state
      resetEmailedTokenState();
      window.history.replaceState(window.history.state, '', '/auth/verify-email');
      globalThis.fetch = vi
        .fn()
        .mockResolvedValue(
          jsonRes(429, { success: false, error: { code: 'RATE_LIMITED' } })
        ) as never;
      await mount();
      expect(screen.getByText('Email Verified!')).toBeTruthy();
      window.history.replaceState(
        reuseState ? window.history.state : {},
        '',
        '/auth/verify-email#token=linkB'
      );
      await act(async () => {
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Email Verified!')).toBeNull();
      expect(screen.getByText('Too many attempts')).toBeTruthy();
      expect(screen.getByText('Try again')).toBeTruthy();
      expect(window.history.state?.ebdaEmailVerified).not.toBe(true);
    }
  );
});
