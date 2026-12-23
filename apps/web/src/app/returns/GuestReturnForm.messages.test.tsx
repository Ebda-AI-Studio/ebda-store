// @vitest-environment jsdom
/** A guest is told the order cannot be returned only when the server judged the order, never when the request did not get through. */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ code: 'NETWORK_ERROR' }));
vi.mock('@/lib/api', () => ({
  api: { post: async () => ({ success: false, error: { code: h.code } }) },
}));
vi.mock('../../lib/api', () => ({
  api: { post: async () => ({ success: false, error: { code: h.code } }) },
}));
vi.mock('../../contexts/LanguageContext', () => ({
  useLanguage: () => ({ language: 'en', t: (en: string) => en }),
}));
vi.mock('@ebda/ui', () => ({
  Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  Select: (p: { onChange?: (v: unknown) => void; onValueChange?: (v: string) => void }) => (
    <select
      aria-label="reason"
      onChange={e => {
        p.onChange?.(e);
        p.onValueChange?.(e.target.value);
      }}
    >
      <option value="" />
      <option value="other">other</option>
    </select>
  ),
}));

import GuestReturnForm from './GuestReturnForm';

afterEach(cleanup);

async function send(code: string) {
  h.code = code;
  const { container } = render(<GuestReturnForm />);
  const [order, contact] = Array.from(container.querySelectorAll('input'));
  fireEvent.change(order!, { target: { value: '1001' } });
  fireEvent.change(contact!, { target: { value: 'a@example.com' } });
  fireEvent.change(container.querySelector('select')!, { target: { value: 'other' } });
  fireEvent.submit(container.querySelector('form')!);
  return (await screen.findByRole('alert')).textContent;
}

describe('a guest return that did not go through', () => {
  it.each(['NETWORK_ERROR', 'TIMEOUT'])('%s never says the request was not sent', async code => {
    expect(await send(code)).toBe(
      'We could not confirm that your return request arrived. Check your connection and try again.'
    );
  });

  it('a repeat request is named as one, not as an ineligible order', async () => {
    expect(await send('INVALID_QUANTITY')).toBe(
      'This order may already have a return request. Contact the store.'
    );
  });

  it.each(['INVALID_ITEM', 'INVALID_BUNDLE_GROUP', 'NO_ITEMS', 'RETURNS_NEED_DO_STORE'])(
    '%s is final, never "try again"',
    async code => {
      expect(await send(code)).toMatch(/not eligible/);
    }
  );

  it('a server failure says to try again', async () => {
    expect(await send('INTERNAL_ERROR')).toBe('Failed to submit return request. Please try again.');
  });

  it('an order that cannot be returned still says so', async () => {
    expect(await send('INVALID_ORDER')).toMatch(/not eligible/);
  });
});
