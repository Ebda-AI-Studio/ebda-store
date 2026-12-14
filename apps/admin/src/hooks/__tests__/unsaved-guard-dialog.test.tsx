// @vitest-environment jsdom
/** The guard's dialog is the real ConfirmHost: default focus must not land on the destructive "Leave" button. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));

import { ConfirmHost } from '../useConfirm';
import { confirmLeaveIfDirty, registerUnsavedGuard } from '../unsaved-navigation';

afterEach(cleanup);

describe('unsaved-changes dialog', () => {
  it('opens with focus inside the dialog but NOT on the destructive Leave button', async () => {
    render(<ConfirmHost />);
    const unregister = registerUnsavedGuard(() => ({
      object: 'Leave this page?',
      consequence: 'Changes are lost.',
      confirmLabel: 'Leave without saving',
    }));
    let answer: Promise<boolean>;
    act(() => {
      answer = confirmLeaveIfDirty();
    });
    const leave = await screen.findByRole('button', { name: 'Leave without saving' });
    await act(async () => {
      await new Promise(r => setTimeout(r, 50));
    });
    expect(document.activeElement).not.toBe(leave);
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    // both actions are real buttons with a 44 px minimum target
    for (const b of [leave, screen.getByRole('button', { name: 'cancel' })]) {
      expect(b.className).toMatch(/\b(min-h-11|h-11|min-h-12|h-12)\b|max-lg:min-h-11/);
    }
    await act(async () => {
      (screen.getByRole('button', { name: 'cancel' }) as HTMLButtonElement).click();
    });
    await expect(answer!).resolves.toBe(false);
    unregister();
  });
});
