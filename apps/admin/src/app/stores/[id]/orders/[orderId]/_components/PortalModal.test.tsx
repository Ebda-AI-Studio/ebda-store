// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PortalModal } from './PortalModal';
import { readFileSync } from 'node:fs';
import path from 'node:path';

afterEach(() => cleanup());

/**
 * The order action bar is sticky + blurred, which makes it the containing block of every `position: fixed` child: a dialog mounted
 * inside it was laid out inside the bar and cut off at the bottom of the screen (found in the browser at 390 x 700).
 */
describe('order dialogs opened from the action bar', () => {
  it('mounts the dialog under <body>, not inside the bar that opened it', async () => {
    const { container } = render(
      <div data-testid="bar">
        <PortalModal isOpen onClose={() => {}} title="Refund part of order" size="md">
          <p>body</p>
        </PortalModal>
      </div>
    );
    const dialog = await screen.findByRole('dialog');
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it('is what all three refund dialogs use', () => {
    for (const file of ['PartialRefundButton', 'RefundButton', 'InstapayRefundButton']) {
      const src = readFileSync(path.join(__dirname, `${file}.tsx`), 'utf8');
      expect(src, file).toContain('<PortalModal');
      expect(src, file).not.toMatch(/<Modal[\s>]/);
    }
  });
});
