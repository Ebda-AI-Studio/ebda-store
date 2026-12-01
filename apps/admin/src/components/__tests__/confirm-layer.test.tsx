// @vitest-environment jsdom
/**
 * The unsaved-changes / confirm dialog fires from INSIDE open modals (Create Coupon, etc.). The host is mounted
 * early in the layout, so at equal z-index it rendered UNDER the page's modal. It must sit on the foundation
 * `modal-top` layer, the coupon modal on the `modal` layer (tokens from the vendored foundation, no raw z numbers).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Modal } from '@ebda/ui';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { ConfirmHost, requestConfirm } from '@/hooks/useConfirm';

// tests run from the repo root (npx vitest run <path>)
const tokensCss = () =>
  readFileSync(resolve(process.cwd(), 'packages/shared/src/foundation/tokens.css'), 'utf8');

/** the foundation layer token a dialog's wrapper stacks on: z-[var(--ebda-layer-modal-top,58)] -> "modal-top" */
const layerToken = (dialog: HTMLElement) =>
  /var\(--ebda-layer-([a-z-]+)[,)]/.exec(dialog.parentElement?.className ?? '')?.[1];

afterEach(() => cleanup());

describe('confirm dialog stacking', () => {
  it('the confirm dialog is on the modal-top layer above an open modal even though the host renders first in the DOM', async () => {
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
    expect(layerToken(confirm)).toBe('modal-top');
    expect(layerToken(coupon)).toBe('modal');
  });

  it('the vendored foundation scale keeps modal-top above modal (the order this test relies on)', () => {
    const n = (name: string) =>
      Number(new RegExp(`--ebda-layer-${name}:\\s*(\\d+)`).exec(tokensCss())?.[1]);
    expect(n('modal-top')).toBeGreaterThan(n('modal'));
  });
});
