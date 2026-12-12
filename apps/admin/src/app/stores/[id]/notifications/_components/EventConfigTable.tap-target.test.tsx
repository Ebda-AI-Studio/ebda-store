// @vitest-environment jsdom
/**
 * The event x channel checkboxes stay 20 px to the eye but sit in a 44 x 44 touch area (tap targets, constitution 28):
 * the label around each box is the hit box, with a 44 px row so neighbouring boxes do not overlap.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { EventConfigTable } from './EventConfigTable';

afterEach(cleanup);

describe('EventConfigTable tap targets', () => {
  it('wraps every channel checkbox in a 44 px hit box that toggles it', () => {
    const onToggle = vi.fn();
    render(
      <EventConfigTable
        events={
          [
            { event: 'order_created', label: 'Order', sms: true, push_notifications: false },
          ] as never
        }
        smsEnabled
        pushEnabled
        saving={false}
        whatsapp={{ kind: 'ready', active: false }}
        onToggleEventChannel={onToggle}
        onSave={() => undefined}
      />
    );
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const box of boxes) {
      const hit = box.closest('[data-tap-box]');
      expect(hit, 'checkbox has a 44 px hit box').not.toBeNull();
      expect(hit!.className).toMatch(/\bh-11\b/);
      expect(hit!.className).toMatch(/\bw-11\b/);
      expect(hit!.className).toMatch(/-mx-3\b/);
    }
    fireEvent.click(boxes[1].closest('[data-tap-box]')!);
    expect(onToggle).toHaveBeenCalledWith(0, 'push_notifications');
  });
});
