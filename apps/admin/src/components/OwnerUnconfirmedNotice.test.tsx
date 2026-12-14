// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: (ns: string) => (key: string, v?: Record<string, unknown>) =>
    `${ns}.${key}${v ? `:${JSON.stringify(v)}` : ''}`,
}));
vi.mock('./AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../lib/api', () => ({ apiGet: vi.fn(async () => ({})) }));

import { SuccessScreen } from '../app/stores/new/_components/SuccessScreen';
import { StoreOwnerUnconfirmedNotice } from './OwnerUnconfirmedNotice';

const TITLE = 'stores.ownerUnconfirmed.title';
const owner = { id: 'u1', email: 'o@x.test', firstName: 'O', lastName: 'W' };
afterEach(cleanup);

describe('the super admin who just made the shop', () => {
  const made = (emailVerified?: boolean) =>
    render(
      <SuccessScreen
        store={{ id: 's1', name: 'S', slug: 'shop' }}
        owner={{ ...owner, emailVerified }}
      />
    );
  it('sees that orders are not mailed yet, for which address, and the way to confirm it', () => {
    made(false);
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText(/ownerUnconfirmed\.body:.*o@x\.test/)).toBeTruthy();
    const link = screen.getByText('stores.ownerUnconfirmed.action');
    expect(link.getAttribute('href')).toBe('/forgot-password');
  });
  it('also when the state could not be read; not for a confirmed owner', () => {
    made(undefined);
    expect(screen.getByText(TITLE)).toBeTruthy();
    cleanup();
    made(true);
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});

describe('the dashboard of that shop', () => {
  it.each([
    ['mail on, not confirmed', true, false, true],
    ['mail on, confirmed', true, true, false],
    ['mail on, not known', true, undefined, false],
    ['mail off', undefined, false, false],
  ])('%s', (_name, emailMeNewOrders, emailVerified, shown) => {
    render(
      <StoreOwnerUnconfirmedNotice
        store={{ settings: { emailMeNewOrders }, owner: { ...owner, emailVerified } }}
      />
    );
    expect(!!screen.queryByText(TITLE)).toBe(shown);
  });
  it('is on the page', () => {
    const page = readFileSync(join(__dirname, '../app/stores/[id]/page.tsx'), 'utf8');
    expect(page).toContain('<StoreOwnerUnconfirmedNotice store={store} />');
  });
});
