// @vitest-environment jsdom
/** A dialog on an Arabic page told a screen reader "Close dialog" in English unless every caller passed its own label. */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Modal } from '../../../../../packages/ui/src/components/Modal';

afterEach(() => {
  cleanup();
  document.documentElement.lang = '';
});

const open = (closeLabel?: string) =>
  render(
    <Modal isOpen onClose={() => {}} title="t" closeLabel={closeLabel}>
      body
    </Modal>
  );

describe('the name of the close button', () => {
  it('is Arabic on an Arabic page', () => {
    document.documentElement.lang = 'ar';
    open();
    expect(screen.getByRole('button', { name: 'إغلاق' })).toBeTruthy();
  });

  it('stays English elsewhere', () => {
    document.documentElement.lang = 'en';
    open();
    expect(screen.getByRole('button', { name: 'Close dialog' })).toBeTruthy();
  });

  it('a caller still names it itself', () => {
    document.documentElement.lang = 'ar';
    open('قفل');
    expect(screen.getByRole('button', { name: 'قفل' })).toBeTruthy();
  });
});
