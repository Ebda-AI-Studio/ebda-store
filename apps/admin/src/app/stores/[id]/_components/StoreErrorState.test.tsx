// @vitest-environment jsdom
/**
 * The store dashboard's error screen: a 403 (staff refused an owner-only read) shows the not-permitted sentence, the
 * store-not-found text stays for a real 404, and an outage keeps its retry button.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('../../../../components/AdminLayout', () => ({
  AdminLayout: ({
    title,
    subtitle,
    children,
  }: {
    title: string;
    subtitle?: string;
    children: React.ReactNode;
  }) => (
    <div>
      <h1>{title}</h1>
      <h2>{subtitle}</h2>
      {children}
    </div>
  ),
}));

import { StoreErrorState } from './StoreErrorState';
import { storeLoadErrorFor } from '../_hooks/useDashboardData';
import { StoreFetchError } from '../../../../hooks/useCurrentStore';

afterEach(cleanup);

describe('StoreErrorState', () => {
  it('forbidden: not-permitted title + sentence, no retry, never store-not-found', () => {
    render(<StoreErrorState storeError="forbidden" onRetry={() => {}} />);
    expect(screen.getByText('forbiddenTitle')).toBeTruthy();
    expect(screen.getByText('forbiddenSubtitle')).toBeTruthy();
    expect(screen.queryByText('notFoundTitle')).toBeNull();
    expect(screen.queryByText('retry')).toBeNull();
  });
  it('not_found: the store-not-found text', () => {
    render(<StoreErrorState storeError="not_found" onRetry={() => {}} />);
    expect(screen.getByText('notFoundTitle')).toBeTruthy();
    expect(screen.queryByText('forbiddenTitle')).toBeNull();
  });
  it('network: the retryable error with a retry button', () => {
    render(<StoreErrorState storeError="network" onRetry={() => {}} />);
    expect(screen.getByText('errorTitle')).toBeTruthy();
    expect(screen.getByText('retry')).toBeTruthy();
  });
});

describe('storeLoadErrorFor maps by HTTP status', () => {
  it('403 -> forbidden, 404 -> not_found, 500 / plain Error -> network', () => {
    expect(storeLoadErrorFor(new StoreFetchError('x', 403))).toBe('forbidden');
    expect(storeLoadErrorFor(new StoreFetchError('Store not found', 404))).toBe('not_found');
    expect(storeLoadErrorFor(new StoreFetchError('x', 500))).toBe('network');
    expect(storeLoadErrorFor(new Error('Store not found'))).toBe('network');
  });
});

describe('the other owner-only pages that read the store show the same not-permitted notice on a 403', () => {
  const ROOT = join(__dirname, '../..');
  for (const f of ['[id]/domain/page.tsx', '[id]/marketing-pixels/page.tsx']) {
    it(f, () => {
      expect(readFileSync(join(ROOT, f), 'utf8')).toContain('<StoreForbiddenNotice />');
    });
  }
});
