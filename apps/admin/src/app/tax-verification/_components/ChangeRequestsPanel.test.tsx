// @vitest-environment jsdom
/** A second press while a tax-change decision is still going sent the decision twice. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(() => new Promise(() => {})),
}));
vi.mock('@/lib/api', () => ({ apiGet, apiPost }));
vi.mock('../../../lib/open-document', () => ({ openProtectedDocument: vi.fn() }));
vi.mock('@/hooks/useConfirm', () => ({ useConfirm: () => vi.fn().mockResolvedValue(true) }));
vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<object>()),
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));

import { ChangeRequestsPanel } from './ChangeRequestsPanel';

afterEach(cleanup);

describe('tax change decisions', () => {
  it('sends one rejection for two presses', async () => {
    apiGet.mockResolvedValue({
      data: {
        requests: [
          {
            id: 'req1',
            storeId: 's1',
            sha256: 'x',
            taxRegistrationNumber: '100200300',
            legalName: 'Test Co',
            precheck: { status: 'clean', flags: [], extracted: null },
          },
        ],
      },
    });
    render(<ChangeRequestsPanel />);
    fireEvent.click(await screen.findByText('changes.reject'));
    fireEvent.change(screen.getByLabelText('changes.reasonLabel'), { target: { value: 'blurry' } });
    const confirm = screen.getByText('changes.confirmReject');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(apiPost).toHaveBeenCalledTimes(1);
  });
});
