// @vitest-environment jsdom
/**
 * When push is not set up on our side yet, the merchant sees a plain "not available yet" note and a disabled form: never
 * server/env instructions.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPost, toast } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@ebda/ui', async importOriginal => ({
  ...(await importOriginal<typeof import('@ebda/ui')>()),
  useToast: () => toast,
}));
const translate = vi.hoisted(
  () => (k: string, v?: Record<string, unknown>) => (v ? `${k} ${JSON.stringify(v)}` : k)
);
vi.mock('../../apps/admin/src/i18n/useT', () => ({ useT: () => translate }));
vi.mock('../../apps/admin/src/lib/api', () => ({ apiGet, apiPost, apiPut: vi.fn() }));

import { BroadcastComposerCard } from '../../apps/admin/src/app/stores/[id]/notifications/_components/BroadcastComposerCard';

afterEach(() => {
  cleanup();
  apiGet.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe('BroadcastComposerCard', () => {
  it('push unavailable: note shown, fields and send disabled, no env names', async () => {
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/push/status')
        ? { data: { available: false, subscribers: 0 }, error: null }
        : { data: { broadcasts: [] }, error: null }
    );
    const { container } = render(<BroadcastComposerCard storeId="s1" />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.getByRole('alert').textContent).toContain('notConfiguredTitle');
    expect((screen.getByText('send') as HTMLButtonElement).closest('button')!.disabled).toBe(true);
    for (const el of Array.from(container.querySelectorAll('input, textarea')))
      expect((el as HTMLInputElement).disabled).toBe(true);
    expect(container.textContent).not.toMatch(/ONESIGNAL|Railway|env/i);
  });

  it('push available: no note', async () => {
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/push/status')
        ? { data: { available: true, subscribers: 3 }, error: null }
        : { data: { broadcasts: [] }, error: null }
    );
    render(<BroadcastComposerCard storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a refused history is an error with a retry, not "nothing sent yet" (register row 4204)', async () => {
    let refused = true;
    apiGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/push/status'))
        return { data: { available: true, subscribers: 3 }, error: null };
      return refused
        ? { data: null, error: { status: 429, message: 'slow down' } }
        : { data: { broadcasts: [] }, error: null };
    });
    render(<BroadcastComposerCard storeId="s1" />);
    expect(await screen.findByText('slow down')).toBeTruthy();
    expect(screen.queryByText('recentEmpty')).toBeNull();
    refused = false;
    fireEvent.click(screen.getByText('defaultRetry'));
    expect(await screen.findByText('recentEmpty')).toBeTruthy();
    expect(screen.queryByText('slow down')).toBeNull();
  });

  const fill = (container: HTMLElement, body: string) => {
    const inputs = container.querySelectorAll('input[type="text"]');
    const areas = container.querySelectorAll('textarea');
    for (const el of [...inputs]) fireEvent.change(el, { target: { value: 'تخفيضات' } });
    for (const el of [...areas]) fireEvent.change(el, { target: { value: body } });
  };
  const ready = async () => {
    apiGet.mockImplementation(async (url: string) =>
      url.endsWith('/push/status')
        ? { data: { available: true, subscribers: 3 }, error: null }
        : { data: { broadcasts: [] }, error: null }
    );
    const r = render(<BroadcastComposerCard storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    return r.container;
  };
  const sendButton = () => screen.getByText('send').closest('button') as HTMLButtonElement;

  it('a text over the push limit says so and cannot be sent', async () => {
    const container = await ready();
    fill(container, 'ع'.repeat(700));
    expect(screen.getByRole('alert').textContent).toBe('tooLong');
    expect(sendButton().disabled).toBe(true);
  });

  it('the result names the devices that got it, not the ones it was tried on', async () => {
    const container = await ready();
    apiPost.mockResolvedValueOnce({ data: { recipients: 5, delivered: 4 }, error: null });
    fill(container, 'خصم');
    fireEvent.click(sendButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.success.mock.calls[0]).toEqual([
      'sentTitle',
      'sentToDevices {"count":4,"total":5}',
    ]);
  });

  it('a push that reached no device is an error and keeps the text', async () => {
    const container = await ready();
    apiPost.mockResolvedValueOnce({ data: { recipients: 5, delivered: 0 }, error: null });
    fill(container, 'خصم');
    fireEvent.click(sendButton());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('خصم');
  });
});
