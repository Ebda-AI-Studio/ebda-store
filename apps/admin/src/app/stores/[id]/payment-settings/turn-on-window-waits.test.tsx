// @vitest-environment jsdom
/**
 * "Test and turn on" takes seconds. The window stays, busy, until the server answered AND the settings were read again:
 * there is never a closed window over a switch that still says Off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PROVIDER_CATALOG } from '@ebda/shared';
import { apiPost, apiRequest } from '../../../../lib/api';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('../../../../lib/api', () => ({ apiPost: vi.fn(), apiPut: vi.fn(), apiRequest: vi.fn() }));

import { ConfirmHost, closeConfirm } from '@/hooks/useConfirm';
import { GatewayConnectCard } from './_components/GatewayConnectCard';
import { CarrierConnectCard } from '../shipping-carriers/_components/CarrierConnectCard';

afterEach(() => {
  act(() => closeConfirm());
  cleanup();
  vi.clearAllMocks();
});

function later<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => (resolve = r));
  return { promise, resolve };
}

function ready(code: string) {
  const entry = PROVIDER_CATALOG.find(p => p.code === code)!;
  const sandbox = Object.fromEntries(entry.fields.map(f => [f.key, { set: true, value: 'x' }]));
  return { entry, config: { provider: code, testMode: true, credentialHints: { sandbox } } };
}

const carrier = PROVIDER_CATALOG.find(p => p.kind === 'shipping' && !p.manual)!.code;
const cards = [
  ['payment gateway', 'kashier', GatewayConnectCard],
  ['courier', carrier, CarrierConnectCard],
] as const;

async function pressThrough(code: string, Card: unknown, onChanged: () => Promise<void>) {
  const confirm = later<unknown>();
  vi.mocked(apiPost).mockResolvedValue({
    data: { outcome: 'ready', mode: 'sandbox', unverifiedConnection: false, confirmToken: 't' },
    error: null,
  } as never);
  vi.mocked(apiRequest).mockReturnValue(confirm.promise as never);
  const View = Card as React.ComponentType<Record<string, unknown>>;
  render(
    <>
      <View {...ready(code)} storeId="s1" onChanged={onChanged} />
      <ConfirmHost />
    </>
  );
  if (!screen.queryByRole('switch', { name: 'enable.label' })) {
    fireEvent.click(screen.getByText('configure'));
  }
  fireEvent.click(screen.getByRole('switch', { name: 'enable.label' }));
  // the window is being prepared: the switch says so
  expect(screen.getByText('enable.testing')).toBeTruthy();
  fireEvent.click(await screen.findByRole('button', { name: 'enable.confirmLabel' }));
  return confirm;
}

describe('a slow "test and turn on"', () => {
  it.each(cards)('%s: the window waits for the answer and the reload', async (_n, code, Card) => {
    const reload = later<void>();
    const onChanged = vi.fn(() => reload.promise);
    const confirm = await pressThrough(code, Card, onChanged);

    const busy = () => screen.getByRole('button', { name: /enable\.testing/ });
    expect((busy() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => confirm.resolve({ data: { activated: true }, error: null }));
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeNull();
    await act(async () => reload.resolve());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('enable.activated')).toBeTruthy();
  });

  it.each(cards)('%s: a call that throws never leaves the window busy', async (_n, code, Card) => {
    const onChanged = vi.fn(async () => undefined);
    const confirm = await pressThrough(code, Card, onChanged);
    await act(async () => confirm.resolve(Promise.reject(new Error('gone'))));
    await waitFor(() =>
      expect(screen.getByRole('dialog').textContent).toContain('messages.failed')
    );
    expect(screen.getByRole('button', { name: 'close' })).toBeTruthy();
  });

  it.each(cards)('%s: a refusal stays in the window with its reason', async (_n, code, Card) => {
    const onChanged = vi.fn(async () => undefined);
    const confirm = await pressThrough(code, Card, onChanged);
    await act(async () =>
      confirm.resolve({ data: null, error: { code: 'SERVER_ERROR', message: 'boom' } })
    );
    expect(onChanged).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('boom'));
    expect(screen.queryByRole('button', { name: 'enable.confirmLabel' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
