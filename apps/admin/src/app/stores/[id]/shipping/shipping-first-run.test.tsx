// @vitest-environment jsdom
/**
 * First run of the shipping rates tab (UX:SHP-1): with nothing priced the merchant is offered ONE price for all of
 * Egypt (fee + optional free-over) and one click saves it; once any rate exists the card is gone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EGYPT_GOVERNORATES } from '@ebda/shared';

// Stable references: the editor's fetch effect depends on `t` and the toast functions.
const { apiGet, apiPut, t, toast } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  t: (k: string) => k,
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@/i18n/useT', () => ({ useT: () => t }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => toast,
}));
vi.mock('../../../../lib/api', () => ({
  apiGet,
  apiPut,
  apiDelete: vi.fn(),
  apiFetch: vi.fn(),
}));

import { AreaRateEditor } from './_components/AreaRateEditor';

const TOTAL_AREAS = EGYPT_GOVERNORATES.reduce((n, g) => n + g.areas.length, 0);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('shipping rates first run', () => {
  it('offers one price for all of Egypt and saves every area in one request', async () => {
    apiGet.mockResolvedValue({ data: { rates: [] }, error: null });
    apiPut.mockResolvedValue({ data: {}, error: null });
    render(<AreaRateEditor storeId="s1" />);

    const save = await screen.findByText('firstRunSave');
    expect((save as HTMLButtonElement).disabled).toBe(true); // nothing typed yet

    fireEvent.change(screen.getByPlaceholderText('firstRunFeePlaceholder'), {
      target: { value: '50' },
    });
    fireEvent.change(screen.getByPlaceholderText('firstRunFreeOverPlaceholder'), {
      target: { value: '1000' },
    });
    fireEvent.click(screen.getByText('firstRunSave'));

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    const [url, body] = apiPut.mock.calls[0] as [
      string,
      { rates: Array<{ deliveryFee: number; freeShippingThreshold?: number; isActive: boolean }> },
    ];
    expect(url).toBe('/api/v1/stores/s1/shipping/area-rates/bulk');
    expect(body.rates).toHaveLength(TOTAL_AREAS);
    expect(body.rates.every(r => r.isActive && r.deliveryFee === 5000)).toBe(true);
    expect(body.rates.every(r => r.freeShippingThreshold === 100000)).toBe(true);
  });

  // Register 3413 (finding 39): the delivery time was only in Settings > Delivery times, so a new shop opened with no dates
  // on its products. It is asked for next to the price, optional, and written as the store-wide estimate.
  describe('delivery time in the same first step', () => {
    const fill = (fee: string) =>
      fireEvent.change(screen.getByPlaceholderText('firstRunFeePlaceholder'), {
        target: { value: fee },
      });

    it('days typed: the price saves, then the store-wide delivery estimate is written on its own key only', async () => {
      apiGet.mockResolvedValue({ data: { rates: [] }, error: null });
      apiPut.mockResolvedValue({ data: {}, error: null });
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      fill('50');
      fireEvent.change(screen.getByLabelText('firstRunDaysMin'), { target: { value: '2' } });
      fireEvent.change(screen.getByLabelText('firstRunDaysMax'), { target: { value: '3' } });
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
      expect(apiPut.mock.calls[0]![0]).toBe('/api/v1/stores/s1/shipping/area-rates/bulk');
      expect(apiPut.mock.calls[1]).toEqual([
        '/api/v1/stores/s1',
        { settings: { deliveryDays: { min: 2, max: 3 } } },
      ]);
    });

    it('days left empty: nothing is written for them (a stored estimate is never overwritten)', async () => {
      apiGet.mockResolvedValue({ data: { rates: [] }, error: null });
      apiPut.mockResolvedValue({ data: {}, error: null });
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      fill('50');
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      expect(apiPut.mock.calls[0]![0]).toContain('/area-rates/bulk');
    });

    // #1524 finding 4: a merchant who already set 3 to 5 days saw empty boxes and replaced it without notice.
    it('the estimate already set is shown in the boxes before it can be replaced', async () => {
      apiGet.mockImplementation(async (url: string) =>
        url.endsWith('/area-rates')
          ? { data: { rates: [] }, error: null }
          : { data: { store: { settings: { deliveryDays: { min: 3, max: 5 } } } }, error: null }
      );
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      await waitFor(() =>
        expect((screen.getByLabelText('firstRunDaysMin') as HTMLInputElement).value).toBe('3')
      );
      expect((screen.getByLabelText('firstRunDaysMax') as HTMLInputElement).value).toBe('5');
    });

    // #1524 review (finding 5): days go out only when they differ from what was loaded, and a clear is deliberate.
    const withStored = (days: { min: number; max: number } | null) =>
      apiGet.mockImplementation(async (url: string) =>
        url.endsWith('/area-rates')
          ? { data: { rates: [] }, error: null }
          : { data: { store: { settings: { deliveryDays: days } } }, error: null }
      );
    const loadedBoxes = async () => {
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      await waitFor(() =>
        expect((screen.getByLabelText('firstRunDaysMin') as HTMLInputElement).value).toBe('3')
      );
    };

    it('the loaded estimate left alone is not written back (another tab may have changed it)', async () => {
      withStored({ min: 3, max: 5 });
      apiPut.mockResolvedValue({ data: {}, error: null });
      await loadedBoxes();
      fill('50');
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      await act(async () => {});
      expect(apiPut).toHaveBeenCalledTimes(1); // the prices only
      expect(apiPut.mock.calls[0]![0]).toContain('/area-rates/bulk');
    });

    it('a changed estimate is written', async () => {
      withStored({ min: 3, max: 5 });
      apiPut.mockResolvedValue({ data: {}, error: null });
      await loadedBoxes();
      fill('50');
      fireEvent.change(screen.getByLabelText('firstRunDaysMax'), { target: { value: '6' } });
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
      expect(apiPut.mock.calls[1]).toEqual([
        '/api/v1/stores/s1',
        { settings: { deliveryDays: { min: 3, max: 6 } } },
      ]);
    });

    it('both boxes cleared on purpose: the stored estimate is removed, and the merchant is told so', async () => {
      withStored({ min: 3, max: 5 });
      apiPut.mockResolvedValue({ data: {}, error: null });
      await loadedBoxes();
      fill('50');
      fireEvent.change(screen.getByLabelText('firstRunDaysMin'), { target: { value: '' } });
      fireEvent.change(screen.getByLabelText('firstRunDaysMax'), { target: { value: '' } });
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2));
      expect(apiPut.mock.calls[1]).toEqual([
        '/api/v1/stores/s1',
        { settings: { deliveryDays: null } },
      ]);
      await waitFor(() =>
        expect(toast.success).toHaveBeenCalledWith('savedTitle', 'firstRunDaysCleared')
      );
    });

    it('what the merchant already typed is not overwritten when the stored estimate arrives late', async () => {
      let release!: () => void;
      const gate = new Promise<void>(r => (release = r));
      apiGet.mockImplementation(async (url: string) => {
        if (url.endsWith('/area-rates')) return { data: { rates: [] }, error: null };
        await gate;
        return { data: { store: { settings: { deliveryDays: { min: 3, max: 5 } } } }, error: null };
      });
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      fireEvent.change(screen.getByLabelText('firstRunDaysMin'), { target: { value: '1' } });
      release();
      await act(async () => {});
      expect((screen.getByLabelText('firstRunDaysMin') as HTMLInputElement).value).toBe('1');
    });

    it('a stored estimate that arrives WHILE the prices save is not taken for a deliberate clear', async () => {
      let releaseStore!: () => void;
      const storeGate = new Promise<void>(r => (releaseStore = r));
      let releasePut!: (v: unknown) => void;
      apiGet.mockImplementation(async (url: string) => {
        if (url.endsWith('/area-rates')) return { data: { rates: [] }, error: null };
        await storeGate;
        return { data: { store: { settings: { deliveryDays: { min: 3, max: 5 } } } }, error: null };
      });
      apiPut.mockImplementation(() => new Promise(r => (releasePut = r)));
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      fill('50'); // days boxes still empty: the store has not answered yet
      fireEvent.click(screen.getByText('firstRunSave'));
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
      releaseStore(); // the slow read lands while the price save is in flight
      await act(async () => {});
      releasePut({ data: {}, error: null });
      await act(async () => {});
      await act(async () => {});
      expect(apiPut).toHaveBeenCalledTimes(1); // the prices only: no `deliveryDays: null`
      expect(toast.success).not.toHaveBeenCalledWith('savedTitle', 'firstRunDaysCleared');
    });

    it('only one of the two days: nothing is saved yet and the card says why', async () => {
      apiGet.mockResolvedValue({ data: { rates: [] }, error: null });
      render(<AreaRateEditor storeId="s1" />);
      await screen.findByText('firstRunSave');
      fill('50');
      fireEvent.change(screen.getByLabelText('firstRunDaysMin'), { target: { value: '2' } });
      fireEvent.click(screen.getByText('firstRunSave'));
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(apiPut).not.toHaveBeenCalled();
    });

    it('the first-run boxes keep their own width (w-full would stack them)', () => {
      apiGet.mockResolvedValue({ data: { rates: [] }, error: null });
      render(<AreaRateEditor storeId="s1" />);
      return screen.findByText('firstRunSave').then(() => {
        for (const label of ['firstRunDaysMin', 'firstRunDaysMax']) {
          expect(screen.getByLabelText(label).className).not.toContain('w-full');
        }
        expect(screen.getByPlaceholderText('firstRunFeePlaceholder').className).not.toContain(
          'w-full'
        );
      });
    });
  });

  it('hides the card once any area already has a price', async () => {
    const first = EGYPT_GOVERNORATES[0];
    apiGet.mockResolvedValue({
      data: {
        rates: [
          {
            country: 'Egypt',
            countryAr: 'مصر',
            governorate: first.en,
            governorateAr: first.ar,
            area: first.areas[0].en,
            areaAr: first.areas[0].ar,
            deliveryFee: 3000,
            freeShippingThreshold: null,
            isActive: true,
            position: 0,
          },
        ],
      },
      error: null,
    });
    render(<AreaRateEditor storeId="s1" />);
    await screen.findByText('perGovernorateTitle');
    expect(screen.queryByTestId('shipping-first-run')).toBeNull();
  });
});
