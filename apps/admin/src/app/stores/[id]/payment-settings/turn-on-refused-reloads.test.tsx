// @vitest-environment jsdom
/**
 * "Test and turn on" that answers an error may still have turned the provider on (the server switches it on before its
 * last writes): the screen reads the settings again, so the switch never says Off for a provider that is taking money.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PROVIDER_CATALOG } from '@ebda/shared';

vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));
vi.mock('next-intl', () => ({ useLocale: () => 'ar' }));
vi.mock('../../../../lib/provider-self-activation', () => ({
  selfActivateProvider: vi.fn(async () => ({
    status: 'error',
    code: 'SERVER_ERROR',
    message: 'boom',
  })),
}));
vi.mock('../../../../lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));

import { GatewayConnectCard } from './_components/GatewayConnectCard';
import { CarrierConnectCard } from '../shipping-carriers/_components/CarrierConnectCard';

afterEach(cleanup);

/** A saved config whose sandbox credentials are complete, so the switch can be pressed. */
function ready(code: string) {
  const entry = PROVIDER_CATALOG.find(p => p.code === code)!;
  const sandbox = Object.fromEntries(entry.fields.map(f => [f.key, { set: true, value: 'x' }]));
  return { entry, config: { provider: code, testMode: true, credentialHints: { sandbox } } };
}

const carrier = PROVIDER_CATALOG.find(p => p.kind === 'shipping' && !p.manual)!.code;

describe('a refused "test and turn on" reloads the settings', () => {
  it.each([
    ['payment gateway', 'kashier', GatewayConnectCard],
    ['courier', carrier, CarrierConnectCard],
  ])('%s', async (_name, code, Card) => {
    const onChanged = vi.fn();
    const View = Card as unknown as React.ComponentType<Record<string, unknown>>;
    render(<View {...ready(code)} storeId="s1" onChanged={onChanged} />);
    if (!screen.queryByRole('switch', { name: 'enable.label' })) {
      fireEvent.click(screen.getByText('configure'));
    }
    fireEvent.click(screen.getByRole('switch', { name: 'enable.label' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(await screen.findByText('boom')).toBeTruthy();
  });
});
