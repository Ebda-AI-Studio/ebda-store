// @vitest-environment jsdom
/** The ETA column of a deleted store's archive: an unknown status reads "not recorded", never "Not submitted". */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/link', () => ({
  default: (p: { children: React.ReactNode }) => <a>{p.children}</a>,
}));
vi.mock('@ebda/ui', () => ({
  Badge: (p: { children: React.ReactNode }) => <span>{p.children}</span>,
}));
const stableT = (k: string) => k;
vi.mock('@/i18n/useT', () => ({ useT: () => stableT }));
vi.mock('@/components/ui/Button', () => ({ buttonVariants: () => '' }));
vi.mock('../mobile/DataTable', () => ({
  DataTable: (p: {
    columns: { header: string; cell: (d: unknown) => React.ReactNode }[];
    data?: unknown[];
    rows?: unknown[];
  }) => {
    const col = p.columns.find(c => c.header === 'columns.eta')!;
    return (
      <div>
        {(p.data ?? p.rows ?? []).map((d, i) => (
          <div key={i}>{col.cell(d)}</div>
        ))}
      </div>
    );
  },
}));

import { FiscalDocumentsTable } from './FiscalDocumentsTable';

afterEach(cleanup);
const base = {
  id: 'x',
  docType: 'receipt',
  number: '1',
  issuedAt: '2026-01-01T00:00:00Z',
  currency: 'EGP',
  totalAmount: 100,
};
const show = (doc: object) =>
  render(
    <FiscalDocumentsTable
      documents={[{ ...base, ...doc }] as never}
      timeZone="UTC"
      openHref={() => '/x'}
      extended
    />
  ).container.textContent;

describe('FiscalDocumentsTable ETA column', () => {
  it('an unknown status (deleted store, nothing joined) says not recorded', () => {
    const t = show({ etaStatus: null, etaKnown: false });
    expect(t).toContain('etaUnknown');
    expect(t).not.toContain('etaNone');
  });
  it('a live store with no status still says not submitted', () => {
    expect(show({ etaStatus: null })).toContain('etaNone');
  });
});
