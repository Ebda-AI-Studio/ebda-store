// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { DangerZone } from './DangerZone';

afterEach(cleanup);

const show = (error: ComponentProps<typeof DangerZone>['error']) =>
  render(
    <DangerZone
      {...({ status: 'suspended', storeId: 's1', error } as ComponentProps<typeof DangerZone>)}
    />
  );

describe('DangerZone: a refused activation', () => {
  it('a missing delivery price shows the reason and leads to the prices', () => {
    show({ code: 'DELIVERY_PRICE_REQUIRED', message: 'Set a delivery price' });
    expect(screen.getByRole('alert').textContent).toContain('Set a delivery price');
    expect(screen.getByRole('link', { name: 'openDelivery' }).getAttribute('href')).toBe(
      '/stores/s1/shipping'
    );
  });

  it('any other refusal shows its reason only', () => {
    show({ code: 'FORBIDDEN', message: 'Not allowed' });
    expect(screen.getByRole('alert').textContent).toContain('Not allowed');
    expect(screen.queryByRole('link', { name: 'openDelivery' })).toBeNull();
  });
});
