// @vitest-environment jsdom
/**
 * The long look step made the page tall, and the text column on the start side ("A store of your own.") was centred on
 * that height, so the top half of the screen was empty. It stays at the top and sticks while the step scrolls (desktop).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/image', () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock('@/i18n/useT', () => ({ useT: (ns?: string) => (key: string) => `${ns}.${key}` }));
vi.mock('../AdminLanguageSwitcher', () => ({ default: () => null }));
vi.mock('../DocumentTitle', () => ({ DocumentTitle: () => null }));
vi.mock('@/lib/use-pinned-light-theme', () => ({ usePinnedLightTheme: () => undefined }));

import { PublicShell } from './PublicShell';

afterEach(cleanup);

describe('PublicShell two-column layout', () => {
  it('keeps the text column at the top and sticky on desktop, never centred on the page height', () => {
    render(
      <PublicShell title="t" wide>
        <p>body</p>
      </PublicShell>
    );
    const aside = screen.getByText('onboarding.shell.title').closest('aside')!;
    const grid = aside.parentElement!;
    expect(grid.className).toContain('items-start');
    expect(grid.className).not.toContain('items-center');
    expect(aside.className).toContain('lg:sticky');
    expect(aside.className).toMatch(/lg:top-\d/);
  });
});
