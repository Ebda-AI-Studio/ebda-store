// @vitest-environment jsdom
/** The add-product step asks before leaving only while something typed is unsaved: a saved product is not a reason to ask. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('../../../lib/api', () => ({ apiPost, adminUiLocale: () => 'en' }));
vi.mock('../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('./StepFrame', () => ({
  StepFrame: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));

import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';
import { ProductStep } from './ProductStep';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const field = (key: string) => screen.getByLabelText(`onboarding.flow.product.${key}`);

describe('ProductStep unsaved-changes guard', () => {
  it('is clean after a successful add even when the stock was changed from its default', async () => {
    apiPost.mockResolvedValue({ data: { id: 'p1' }, error: null });
    render(
      <ProductStep
        storeId="s1"
        addedCount={0}
        onBack={() => {}}
        onAdded={() => {}}
        onDone={() => {}}
      />
    );
    expect(hasUnsavedChanges()).toBe(false);

    fireEvent.change(field('name'), { target: { value: 'Made-up lamp' } });
    fireEvent.change(field('price'), { target: { value: '120' } });
    fireEvent.change(field('stock'), { target: { value: '5' } });
    expect(hasUnsavedChanges()).toBe(true);

    fireEvent.click(screen.getByText('onboarding.flow.product.add'));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));

    // typing the next product asks again
    fireEvent.change(field('name'), { target: { value: 'Second' } });
    expect(hasUnsavedChanges()).toBe(true);
  });

  it('stays dirty when the add fails', async () => {
    apiPost.mockResolvedValue({ data: null, error: { code: 'X' } });
    render(
      <ProductStep
        storeId="s1"
        addedCount={0}
        onBack={() => {}}
        onAdded={() => {}}
        onDone={() => {}}
      />
    );
    fireEvent.change(field('name'), { target: { value: 'Made-up lamp' } });
    fireEvent.change(field('price'), { target: { value: '120' } });
    fireEvent.click(screen.getByText('onboarding.flow.product.add'));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(hasUnsavedChanges()).toBe(true);
  });
});
