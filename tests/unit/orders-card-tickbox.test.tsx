// @vitest-environment jsdom
/**
 * Orders app list: the tick box for a cash order sits over the card's end corner, where the status label is. The label makes
 * room for it. The list page puts the box right before the card, and the card reads that from the markup.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, cleanup } from '@testing-library/react';
import { OrderCard } from '../../apps/orders/src/components/OrderCard';
import { LanguageProvider } from '../../apps/orders/src/contexts/LanguageContext';

vi.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: React.PropsWithChildren<{ href: string }>) =>
    React.createElement('a', { href, ...rest }, children),
}));

afterEach(cleanup);

/** Tailwind's arbitrary variant for "a card that follows a tick box": 2.25rem free at the end of the top row. */
const ROOM = '[button+div>a_&]:pe-9';

function topRow(withBox: boolean) {
  const { container } = render(
    <LanguageProvider>
      <div className="relative">
        {withBox && <button type="button" aria-label="tick" />}
        <OrderCard
          storeId="s"
          order={{
            id: 'o1',
            orderNumber: 'ORD-1',
            status: 'pending',
            paymentStatus: 'unpaid',
            total: 1000,
            createdAt: '2026-12-22T10:00:00.000Z',
          }}
        />
      </div>
    </LanguageProvider>
  );
  return container.querySelector('a > div') as HTMLElement;
}

describe('orders app: the status label stays clear of the tick box', () => {
  it('the top row makes room only when a tick box precedes the card', () => {
    const row = topRow(true);
    expect(row.classList.contains(ROOM)).toBe(true);
    expect(row.matches('button+div>a>div')).toBe(true);
    cleanup();
    expect(topRow(false).matches('button+div>a>div')).toBe(false);
  });

  it('the list page still renders the tick box right before the card', () => {
    const page = readFileSync(
      resolve(__dirname, '../../apps/orders/src/app/orders/page.tsx'),
      'utf8'
    );
    expect(page).toMatch(/<\/button>\s*\)\}\s*<OrderCard\b/);
  });
});
