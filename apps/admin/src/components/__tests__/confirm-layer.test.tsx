// @vitest-environment jsdom
/**
 * The unsaved-changes / confirm dialog fires from INSIDE open modals (Create Coupon, etc.). The host is mounted
 * early in the layout, so with equal z-50 it rendered UNDER the page's modal. It must sit on the `top` layer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Modal } from '@ebda/ui';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { ConfirmHost, requestConfirm } from '@/hooks/useConfirm';

const z = (cls: string) => Number(/z-\[?(\d+)\]?/.exec(cls)?.[1]);
const layerOf = (dialog: HTMLElement) => z(dialog.parentElement?.className ?? '');

afterEach(() => cleanup());

describe('confirm dialog stacking', () => {
  it('the confirm dialog is above an open modal even though the host renders first in the DOM', async () => {
    render(
      <>
        <ConfirmHost />
        <Modal isOpen onClose={() => {}} title="Create coupon">
          <input aria-label="code" />
        </Modal>
      </>
    );
    await act(async () => {
      void requestConfirm({ object: 'Leave this page?', consequence: 'c', confirmLabel: 'Leave' });
    });
    const dialogs = screen.getAllByRole('dialog');
    expect(dialogs).toHaveLength(2);
    const confirm = dialogs.find(d => d.textContent?.includes('Leave this page?'))!;
    const coupon = dialogs.find(d => d.textContent?.includes('Create coupon'))!;
    expect(layerOf(confirm)).toBeGreaterThan(layerOf(coupon));
  });
});
