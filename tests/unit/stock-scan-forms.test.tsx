// @vitest-environment jsdom
/**
 * Scan page: a quantity field must be clearable (snapping "" back to 1 turned a typed 5 into 15), and a count that was
 * closed but not approved must stay reachable (the list asked for open counts only, so it disappeared).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPost } = vi.hoisted(() => ({
  apiGet: vi.fn(async (url: string) => {
    if (url.includes('/lookup'))
      return {
        data: { barcode: '1', productId: 'p1', variantId: null, productName: 'Tee', inventory: 3 },
        error: null,
      };
    const waiting = {
      id: 'c1',
      status: 'closed',
      note: 'Shelf A',
      lineCount: 2,
      createdAt: '2026-01-01T00:00:00Z',
    };
    return { data: url.endsWith('status=closed') ? [waiting] : [], error: null };
  }),
  apiPost: vi.fn(async () => ({
    data: { qtyReceived: 5, previousInventory: 3, newInventory: 8 },
    error: null,
  })),
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('../../apps/admin/src/i18n/useT', () => {
  const t = (k: string) => k;
  return { useT: () => t };
});
vi.mock('../../apps/admin/src/components/AdminLayout', () => ({
  AdminLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../apps/admin/src/hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../apps/admin/src/hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../apps/admin/src/lib/barcode-scanner', () => ({
  cameraScanAvailable: () => false,
  createScanDetector: vi.fn(),
}));
vi.mock('../../apps/admin/src/lib/api', () => ({ apiGet, apiPost }));

import Page from '../../apps/admin/src/app/stores/[id]/stock/scan/page';

afterEach(() => {
  cleanup();
  apiPost.mockClear();
});

describe('scan receive', () => {
  it('the quantity can be emptied and retyped, and an empty one cannot be sent', async () => {
    render(<Page />);
    const code = screen.getByPlaceholderText('barcodeInputPlaceholder');
    fireEvent.change(code, { target: { value: '1' } });
    fireEvent.keyDown(code, { key: 'Enter' });
    // found beside its visible label, so the old field is found too and the test fails on the fault itself
    const qty = (await screen.findByText('qtyLabel')).parentElement!.querySelector('input')!;
    const send = screen.getByText('submitReceive').closest('button') as HTMLButtonElement;

    fireEvent.change(qty, { target: { value: '' } });
    expect(qty.value).toBe('');
    expect(send.disabled).toBe(true);

    fireEvent.change(qty, { target: { value: '5' } });
    fireEvent.click(send);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/inventory/receive', {
        barcode: '1',
        qty: 5,
      })
    );
  });
});

describe('stock count', () => {
  it('a closed count that waits for approval is listed', async () => {
    render(<Page />);
    fireEvent.click(screen.getByText('modeCount', { selector: 'button, button *' }));
    expect(await screen.findByText('Shelf A')).toBeTruthy();
    expect(screen.getByText('counting.awaitingApproval')).toBeTruthy();
  });
});

describe('stock count list that did not load', () => {
  it('says so with Retry, never "no open count"', async () => {
    apiGet.mockResolvedValueOnce({ data: null, error: { message: 'boom' } } as never);
    render(<Page />);
    fireEvent.click(screen.getByText('modeCount', { selector: 'button, button *' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('counting.noOpenSession')).toBeNull();
    fireEvent.click(screen.getByText('retry'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('stock count line', () => {
  it('an emptied field sends nothing; a typed 0 is sent', async () => {
    const usual = apiGet.getMockImplementation()!;
    apiGet.mockImplementation((async (url: string) => {
      if (url.includes('/lookup')) return usual(url);
      if (url.endsWith('status=open'))
        return {
          data: [{ id: 'o1', status: 'open', note: 'Back room', lineCount: 0 }],
          error: null,
        };
      if (url.endsWith('status=closed')) return { data: [], error: null };
      return { data: { id: 'o1', status: 'open', note: null, lines: [] }, error: null };
    }) as never);
    render(<Page />);
    fireEvent.click(screen.getByText('modeCount', { selector: 'button, button *' }));
    fireEvent.click(await screen.findByText('Back room'));
    const code = await screen.findByPlaceholderText('barcodeInputPlaceholder');
    fireEvent.change(code, { target: { value: '1' } });
    fireEvent.keyDown(code, { key: 'Enter' });
    const counted = (await screen.findByText('counting.counted')).parentElement!.querySelector(
      'input'
    )!;
    const send = screen.getByText('counting.submitLine').closest('button') as HTMLButtonElement;

    fireEvent.change(counted, { target: { value: '' } });
    expect(send.disabled).toBe(true);
    fireEvent.change(counted, { target: { value: '0' } });
    fireEvent.click(send);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/api/v1/stores/s1/inventory/count-sessions/o1/lines',
        expect.objectContaining({ countedQty: 0 })
      )
    );
    apiGet.mockImplementation(usual);
  });
});
