// @vitest-environment jsdom
/** The heart on a product card saves the product for real, and says so only when it did. */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import React from 'react';
import { render, cleanup, act, fireEvent } from '@testing-library/react';

const ctx = vi.hoisted(() => ({
  post: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  del: null as unknown as ReturnType<typeof import('vitest').vi.fn>,
  toast: null as unknown as Record<
    'success' | 'error' | 'replaceToast',
    ReturnType<typeof import('vitest').vi.fn>
  >,
}));

vi.mock('../../apps/web/src/contexts/LanguageContext', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useLanguage: () => ({ language: 'en', isRtl: false, t: (en: string) => en }),
}));
vi.mock('../../apps/web/src/contexts/StoreContext', () => ({
  useStore: () => ({ store: { theme: {} }, layout: null }),
  useStoreUrl: () => (p: string) => p,
  useStoreTemplate: () => 'qamar',
}));
vi.mock('../../apps/web/src/hooks/useNumerals', () => ({
  useNumerals: () => ({ localize: (v: string | number) => String(v), numerals: 'latn' }),
  useStoreNumerals: () => 'latn',
}));
vi.mock('../../apps/web/src/hooks/useLocalePrice', () => ({
  useLocalePrice: () => (n: number) => `EGP ${n / 100}`,
}));
vi.mock('next/image', () => ({
  __esModule: true,
  default: ({ src, alt }: { src: string; alt?: string }) =>
    React.createElement('img', { src, alt }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, prefetch: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    prefetch: _p,
    ...rest
  }: React.PropsWithChildren<{ href: string; prefetch?: boolean }>) =>
    React.createElement('a', { href, ...rest }, children),
}));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useOptionalToast: () => ctx.toast,
}));
// The real path: from tests/unit the '@/' form resolves to no app, so a mock written that way replaces nothing.
vi.mock('../../apps/web/src/lib/api', async importOriginal => {
  const real = await importOriginal<{ api: object }>();
  return {
    ...real,
    // The real client behind, so anything else the card reads keeps working.
    api: Object.assign(Object.create(real.api), {
      post: (...a: unknown[]) => ctx.post(...a),
      delete: (...a: unknown[]) => ctx.del(...a),
    }),
  };
});

import { StorefrontProductCard } from '../../apps/web/src/templates/shared/StorefrontProductCard';
import { EditorModeProvider } from '../../apps/web/src/builder/render/editor-mode';

beforeEach(() => {
  ctx.post = vi.fn(async () => ({ success: true }));
  ctx.del = vi.fn(async () => ({ success: true }));
  ctx.toast = { success: vi.fn(), error: vi.fn(), replaceToast: vi.fn(() => 'toast-1') };
});
afterEach(cleanup);

function renderCard(inEditor = false) {
  const { container } = render(
    <EditorModeProvider value={inEditor}>
      <StorefrontProductCard
        product={{ id: 'p1', slug: 'linen-abaya', name: 'Linen Abaya', price: 149000, images: [] }}
        isRtl={false}
        currency="EGP"
        pack="qamar"
        urlPrefix=""
      />
    </EditorModeProvider>
  );
  return container.querySelector('[data-card-chrome="heart"]') as HTMLButtonElement;
}

const tap = (button: HTMLElement) =>
  act(async () => {
    fireEvent.click(button);
  });

describe('product card heart', () => {
  it('saves the product and fills the heart', async () => {
    const heart = renderCard();
    await tap(heart);
    expect(ctx.post).toHaveBeenCalledWith('/wishlist', { productId: 'p1' });
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    expect(ctx.toast.success).toHaveBeenCalledWith('Added to wishlist', expect.any(String));
  });

  it('a second tap removes it', async () => {
    const heart = renderCard();
    await tap(heart);
    await tap(heart);
    expect(ctx.del).toHaveBeenCalledWith('/wishlist/product/p1');
    expect(heart.getAttribute('aria-pressed')).toBe('false');
  });

  it('a tap while the save is under way is ignored', async () => {
    let answer: (v: { success: boolean }) => void = () => {};
    ctx.post = vi.fn(() => new Promise(resolve => (answer = resolve)));
    const heart = renderCard();
    await tap(heart);
    await tap(heart);
    expect(ctx.post).toHaveBeenCalledTimes(1);
    expect(ctx.del).not.toHaveBeenCalled();
    await act(async () => answer({ success: true }));
    expect(heart.getAttribute('aria-pressed')).toBe('true');
    await tap(heart);
    expect(ctx.del).toHaveBeenCalledTimes(1);
  });

  it('a signed-out shopper is offered sign-in, not "try again"', async () => {
    window.history.pushState(null, '', '/products?size=M');
    ctx.post = vi.fn(async () => ({ success: false, error: { code: 'UNAUTHORIZED' } }));
    const heart = renderCard();
    await tap(heart);
    expect(heart.getAttribute('aria-pressed')).toBe('false');
    expect(ctx.toast.success).not.toHaveBeenCalled();
    expect(ctx.toast.error).not.toHaveBeenCalled();
    expect(ctx.toast.replaceToast).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        title: 'Sign in first',
        // under the text, so the message keeps its width; back to the same filtered list
        action: {
          label: 'Sign In',
          href: '/auth/login?redirect=%2Fproducts%3Fsize%3DM',
          below: true,
        },
      })
    );
  });

  it('in the page editor the heart sends no request', async () => {
    const heart = renderCard(true);
    await tap(heart);
    await tap(heart);
    expect(ctx.post).not.toHaveBeenCalled();
    expect(ctx.del).not.toHaveBeenCalled();
  });

  it('a refused save leaves the heart empty and says it failed', async () => {
    ctx.post = vi.fn(async () => ({ success: false, error: { code: 'NETWORK_ERROR' } }));
    const heart = renderCard();
    await tap(heart);
    expect(ctx.post).toHaveBeenCalledTimes(1);
    expect(heart.getAttribute('aria-pressed')).toBe('false');
    expect(ctx.toast.success).not.toHaveBeenCalled();
    expect(ctx.toast.error).toHaveBeenCalledWith(
      'Error',
      'Failed to update wishlist. Please try again.'
    );
  });
});
