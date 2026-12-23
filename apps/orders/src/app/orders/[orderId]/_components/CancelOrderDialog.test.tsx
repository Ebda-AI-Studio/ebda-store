// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MESSAGES } from '@/i18n/messages';
import adminAr from '../../../../../../admin/src/i18n/messages/ar.json';
import adminEn from '../../../../../../admin/src/i18n/messages/en.json';
import { CancelOrderDialog } from './CancelOrderDialog';

vi.mock('@/contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: MESSAGES.en, locale: 'en' }),
}));

afterEach(cleanup);
const words = MESSAGES.en.detail.cancelDialog;

describe('CancelOrderDialog', () => {
  it('uses the words the admin already asks with, in both languages', () => {
    for (const [locale, admin] of [
      ['en', adminEn],
      ['ar', adminAr],
    ] as const) {
      const theirs = admin.orders.detail.cancelDialog;
      expect(MESSAGES[locale].detail.cancelDialog).toEqual({
        object: theirs.object,
        consequence: theirs.consequence,
        confirmLabel: theirs.confirmLabel,
        keepLabel: theirs.keepLabel,
      });
    }
  });

  it('names the order, and cancels only on the confirm button', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<CancelOrderDialog open number="1001" onConfirm={onConfirm} onClose={onClose} />);
    expect(screen.getByText(words.object.replace('{number}', '1001'))).toBeTruthy();
    expect(screen.getByText(words.consequence)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: words.keepLabel }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: words.confirmLabel }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
