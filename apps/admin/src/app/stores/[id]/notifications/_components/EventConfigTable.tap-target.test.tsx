// @vitest-environment jsdom
/**
 * The event x channel checkboxes stay 20 px to the eye but sit in a 44 x 44 touch area (tap targets, constitution 28):
 * the label around each box is the hit box, and it hands its extra room back with a negative margin so rows do not grow.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { EventConfigTable } from './EventConfigTable';

afterEach(cleanup);

describe('EventConfigTable tap targets', () => {
  it('wraps every channel checkbox in a 44 px label that toggles it', () => {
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
        onToggleEventChannel={onToggle}
        onSave={() => undefined}
      />
    );
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const box of boxes) {
      const hit = box.closest('label');
      expect(hit, 'checkbox has a label hit box').not.toBeNull();
      expect(hit!.className).toMatch(/\bh-11\b/);
      expect(hit!.className).toMatch(/\bw-11\b/);
      expect(hit!.className).toMatch(/-m-3\b/);
    }
    fireEvent.click(boxes[1].closest('label')!);
    expect(onToggle).toHaveBeenCalledWith(0, 'push_notifications');
  });
});
