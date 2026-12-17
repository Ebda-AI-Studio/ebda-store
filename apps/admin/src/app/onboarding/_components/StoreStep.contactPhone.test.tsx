// @vitest-environment jsdom
/**
 * SHOP-PHONE-AT-SETUP-1216: setup asks ONCE for the shop contact number next to the name and the link. It starts as the private
 * sign-up mobile and is editable; what stays is sent with the store and is shown to shoppers; a blank sends nothing; a wrong number
 * stops the create before any request. The field is a 44 px foundation field (FIELD_CLASSES), LTR, with a phone keypad.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FIELD_CLASSES } from '@/components/ui/tokens';

const { apiGet, apiPost, suggest } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  suggest: vi.fn(),
}));
vi.mock('../../../lib/api', () => ({ apiGet, apiPost }));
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

const phoneField = () =>
  screen.getByLabelText('onboarding.flow.store.contactPhone') as HTMLInputElement;

async function readyToCreate(signupPhone?: string) {
  suggest.mockReturnValue(['my-shop']);
  apiGet.mockResolvedValue({
    data: { available: true, slug: 'my-shop', host: 'my-shop.ebda.app' },
    error: null,
  });
  apiPost.mockResolvedValue({
    data: { store: { id: 's1', name: 'My Shop', slug: 'my-shop' }, lookApplied: true },
    error: null,
  });
  const onCreated = vi.fn();
  render(<StoreStep signupPhone={signupPhone} onCreated={onCreated} />);
  fireEvent.change(screen.getByLabelText('onboarding.flow.store.name'), {
    target: { value: 'My Shop' },
  });
  await waitFor(() =>
    expect(document.getElementById('store-slug-status')!.textContent).toContain(
      'onboarding.flow.store.available'
    )
  );
  return onCreated;
}
const submit = () => fireEvent.submit(document.getElementById('store-form')!);

describe('shop contact number at setup', () => {
  it('starts as the sign-up mobile, is editable, and says it is shown to shoppers', () => {
    suggest.mockReturnValue([]);
    render(<StoreStep signupPhone="01012345678" onCreated={vi.fn()} />);
    expect(phoneField().value).toBe('01012345678');
    fireEvent.change(phoneField(), { target: { value: '01199998888' } });
    expect(phoneField().value).toBe('01199998888');
    expect(screen.getByText('onboarding.flow.store.contactPhoneHelp')).toBeTruthy();
    expect(phoneField().getAttribute('aria-describedby')).toContain('store-contact-phone-help');
  });

  it('is a phone keypad field, LTR, and a 44 px foundation field', () => {
    suggest.mockReturnValue([]);
    render(<StoreStep onCreated={vi.fn()} />);
    const f = phoneField();
    expect(f.type).toBe('tel');
    expect(f.getAttribute('inputmode')).toBe('tel');
    expect(f.getAttribute('dir')).toBe('ltr');
    expect(f.className).toBe(FIELD_CLASSES);
    expect(FIELD_CLASSES).toContain('h-11');
    expect(f.value).toBe('');
  });

  it('sends the number that stays with the store (the sign-up number by default)', async () => {
    const onCreated = await readyToCreate('01012345678');
    submit();
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls[0][0]).toBe('/api/v1/onboarding/store');
    expect(apiPost.mock.calls[0][1]).toMatchObject({
      name: 'My Shop',
      slug: 'my-shop',
      contactPhone: '01012345678',
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
  });

  it('sends the edited number, not the sign-up one', async () => {
    await readyToCreate('01012345678');
    fireEvent.change(phoneField(), { target: { value: ' 01199998888 ' } });
    submit();
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls[0][1].contactPhone).toBe('01199998888');
  });

  it('a cleared field sends no contact number at all', async () => {
    await readyToCreate('01012345678');
    fireEvent.change(phoneField(), { target: { value: '' } });
    submit();
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect('contactPhone' in apiPost.mock.calls[0][1]).toBe(false);
  });

  it('a wrong number is refused before any request, with the message under the field', async () => {
    await readyToCreate('01012345678');
    fireEvent.change(phoneField(), { target: { value: 'call me' } });
    submit();
    await waitFor(() =>
      expect(document.getElementById('store-contact-phone-error')!.textContent).toBe(
        'onboarding.flow.store.contactPhoneInvalid'
      )
    );
    expect(apiPost).not.toHaveBeenCalled();
  });
});
