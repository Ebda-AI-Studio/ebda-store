// @vitest-environment jsdom
/**
 * Onboarding renders inside PublicShell, not AdminLayout. The unsaved-changes warning opens through requestConfirm(),
 * which only shows a dialog when a ConfirmHost is mounted. Without one the first Back press after typing a shop name
 * was a dead press (the promise never settled) and the second Back left with only the browser's own prompt.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ isAuthenticated: false, user: null }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('next/image', () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));
vi.mock('@/i18n/useT', () => ({ useT: (ns?: string) => (key: string) => `${ns}.${key}` }));
vi.mock('../AdminLanguageSwitcher', () => ({ default: () => null }));
vi.mock('../DocumentTitle', () => ({ DocumentTitle: () => null }));
vi.mock('@/lib/use-pinned-light-theme', () => ({ usePinnedLightTheme: () => undefined }));

import { PublicShell } from './PublicShell';
import { requestConfirm } from '@/hooks/useConfirm';

afterEach(cleanup);

describe('PublicShell hosts the confirm dialog', () => {
  it('shows the unsaved-changes warning opened by requestConfirm', async () => {
    render(
      <PublicShell title="t">
        <p>body</p>
      </PublicShell>
    );
    let answer: Promise<boolean> | undefined;
    await act(async () => {
      answer = requestConfirm({
        object: 'WARN-OBJECT',
        consequence: 'WARN-CONSEQUENCE',
        confirmLabel: 'LEAVE-NOW',
        tone: 'danger',
      });
    });
    expect(screen.getByText('WARN-OBJECT')).toBeTruthy();
    expect(screen.getAllByText('WARN-OBJECT')).toHaveLength(1);
    await act(async () => {
      screen.getByRole('button', { name: 'LEAVE-NOW' }).click();
    });
    await expect(answer).resolves.toBe(true);
  });
});
