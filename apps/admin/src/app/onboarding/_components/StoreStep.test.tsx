// @vitest-environment jsdom
/** B2.3 layout: name, then the link as one LTR input group with a fixed suffix and an aria-live status line. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPost, apiPut, suggest } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  suggest: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ apiGet, apiPost, apiPut }));
vi.mock('../../../lib/ebda-tracker', () => ({ getEbdaTracker: () => null }));
vi.mock('./store-link', () => ({ suggestStoreLinks: suggest }));
vi.mock('@/components/support/RequestForm', () => ({ RequestForm: () => null }));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));

import { StoreStep } from './StoreStep';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const slugInput = () => screen.getByLabelText('onboarding.flow.store.slug') as HTMLInputElement;
const status = () => document.getElementById('store-slug-status')!;

function checkReturns(result: Record<string, unknown>) {
  apiGet.mockResolvedValue({ data: result, error: null });
}

describe('StoreStep link group', () => {
  it('lays out name, helper under the label, then an LTR group with the fixed suffix in <bdi dir=ltr>', () => {
    suggest.mockReturnValue([]);
    render(<StoreStep onCreated={vi.fn()} />);
    expect(screen.getByLabelText('onboarding.flow.store.name')).toBeTruthy();
    const group = screen.getByTestId('store-link-group');
    expect(group.getAttribute('dir')).toBe('ltr');
    expect(group.contains(slugInput())).toBe(true);
    const suffix = group.querySelector('bdi')!;
    expect(suffix.getAttribute('dir')).toBe('ltr');
    expect(suffix.textContent).toBe('.ebda.app');
    expect(screen.getByText('onboarding.flow.store.slugHelp')).toBeTruthy();
    expect(status().getAttribute('aria-live')).toBe('polite');
    expect(slugInput().getAttribute('aria-describedby')).toContain('store-slug-status');
  });

  it('fills the link from the integration point after 300 ms and checks it: checking, then free', async () => {
    suggest.mockReturnValue(['my-shop']);
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'My Shop' },
    });
    expect(slugInput().value).toBe('');
    await waitFor(() => expect(slugInput().value).toBe('my-shop'));
    expect(status().textContent).toContain('onboarding.flow.store.checking');
    await waitFor(() => expect(status().textContent).toContain('onboarding.flow.store.available'), {
      timeout: 2000,
    });
    expect(status().querySelector('svg')).toBeTruthy();
    expect(status().className).toContain('text-sm');
  });

  it('stops following the name once the merchant edits the link himself', async () => {
    suggest.mockReturnValue(['from-name']);
    checkReturns({ available: true, slug: 'mine', host: 'mine.ebda.app' });
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(slugInput(), { target: { value: 'mine' } });
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'Other' },
    });
    await new Promise(r => setTimeout(r, 450));
    expect(slugInput().value).toBe('mine');
  });

  it('taken with alternatives: sentence + up to 2 chips that fill the link when pressed', async () => {
    suggest.mockReturnValue(['taken-one', 'taken-one-2', 'taken-one-3', 'taken-one-4']);
    apiGet.mockImplementation(async (url: string) => {
      const slug = new URL(url, 'http://x').searchParams.get('slug')!;
      return slug === 'taken-one'
        ? {
            data: { available: false, slug, host: `${slug}.ebda.app`, reason: 'SLUG_TAKEN' },
            error: null,
          }
        : { data: { available: true, slug, host: `${slug}.ebda.app` }, error: null };
    });
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'Taken One' },
    });
    await waitFor(() => expect(status().textContent).toContain('onboarding.flow.store.takenTry'), {
      timeout: 2000,
    });
    const chips = [...status().querySelectorAll('button')];
    expect(chips.map(c => c.textContent)).toEqual(['taken-one-2', 'taken-one-3']);
    fireEvent.click(chips[0]!);
    expect(slugInput().value).toBe('taken-one-2');
    await waitFor(() => expect(status().textContent).toContain('onboarding.flow.store.available'), {
      timeout: 2000,
    });
  });

  it('taken with no alternative available: says so and offers no empty "try one of these"', async () => {
    suggest.mockReturnValue([]);
    checkReturns({
      available: false,
      slug: 'taken-one',
      host: 'taken-one.ebda.app',
      reason: 'SLUG_TAKEN',
    });
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(slugInput(), { target: { value: 'taken-one' } });
    await waitFor(() => expect(status().textContent).toBe('onboarding.flow.store.taken'), {
      timeout: 2000,
    });
    expect(status().querySelectorAll('button')).toHaveLength(0);
  });

  it('an invalid link is refused locally with the format sentence, without a request, and blocks Continue', async () => {
    suggest.mockReturnValue([]);
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(slugInput(), { target: { value: 'Ab!' } });
    await waitFor(() => expect(status().textContent).toBe('onboarding.flow.store.invalid'));
    expect(apiGet).not.toHaveBeenCalled();
    expect(
      (screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it('Continue creates the store with the existing request body and hands it on', async () => {
    suggest.mockReturnValue(['my-shop']);
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    const created = { id: 's1', name: 'My Shop' };
    apiPost.mockResolvedValue({ data: { store: created }, error: null });
    const onCreated = vi.fn();
    render(<StoreStep onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'My Shop' },
    });
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(next);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, true));
    expect(apiPost).toHaveBeenCalledWith('/api/v1/onboarding/store', {
      name: 'My Shop',
      slug: 'my-shop',
      language: 'en',
    });
  });

  it('the shop number typed in setup is saved to the store contact, and the sign-up number is not sent', async () => {
    suggest.mockReturnValue(['my-shop']);
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    apiPost.mockResolvedValue({ data: { store: { id: 's1', name: 'My Shop' } }, error: null });
    apiPut.mockResolvedValue({ data: {}, error: null });
    const onCreated = vi.fn();
    render(<StoreStep onCreated={onCreated} />);
    expect(screen.getByText('onboarding.flow.store.shopPhoneHelp')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'My Shop' },
    });
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.shopPhone'), {
      target: { value: '010 1234 5678' },
    });
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(next);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(apiPut).toHaveBeenCalledWith('/api/v1/stores/s1/contact', { phone: '010 1234 5678' });
    expect(JSON.stringify(apiPost.mock.calls[0][1])).not.toContain('5678');
  });

  it('an invalid shop number stops the creation with its own message; empty is fine', async () => {
    suggest.mockReturnValue(['my-shop']);
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'My Shop' },
    });
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.shopPhone'), {
      target: { value: 'abc' },
    });
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(next);
    expect(await screen.findByText('onboarding.flow.store.shopPhoneInvalid')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('an empty name shows the name-required copy', async () => {
    suggest.mockReturnValue([]);
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(slugInput(), { target: { value: 'my-shop' } });
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false), { timeout: 2000 });
    fireEvent.click(next);
    expect(await screen.findByText('onboarding.flow.store.nameRequired')).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('while the shop is being made, one short line says so (announced), and a second press does nothing', async () => {
    suggest.mockReturnValue(['my-shop']);
    checkReturns({ available: true, slug: 'my-shop', host: 'my-shop.ebda.app' });
    let finish: (v: unknown) => void = () => undefined;
    apiPost.mockReturnValue(new Promise(r => (finish = r)));
    render(<StoreStep onCreated={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
      target: { value: 'My Shop' },
    });
    const next = screen.getByRole('button', { name: 'onboarding.flow.next' }) as HTMLButtonElement;
    await waitFor(() => expect(next.disabled).toBe(false), { timeout: 2000 });
    // the live region exists BEFORE the press (a region added together with its text is not announced) and is empty
    const live = screen.getByTestId('store-creating');
    expect(live.getAttribute('role')).toBe('status');
    expect(live.textContent).toBe('');
    fireEvent.click(next);
    await waitFor(() => expect(live.textContent).toBe('onboarding.flow.store.creating'));
    expect(next.disabled).toBe(true);
    fireEvent.submit(document.getElementById('store-form')!);
    fireEvent.submit(document.getElementById('store-form')!);
    expect(apiPost).toHaveBeenCalledTimes(1);
    finish({ data: null, error: { code: 'X', message: 'x', status: 500 } });
    await waitFor(() => expect(live.textContent).toBe(''));
  });
});
