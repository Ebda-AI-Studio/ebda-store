// @vitest-environment jsdom
/**
 * Removing a picture also deletes the stored file, so the question has to come first: asked after the
 * delete, "Cancel" kept the address on the variant while the file was already gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiDelete = vi.hoisted(() => vi.fn(async () => ({ data: {}, error: null })));

vi.mock('@/i18n/useT', () => ({ useT: (ns: string) => (k: string) => `${ns}.${k}` }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/image', () => ({ default: () => null }));
vi.mock('../lib/api', async original => ({
  ...(await original<Record<string, unknown>>()),
  apiDelete,
}));

import { ImageUpload } from './ImageUpload';

const PICTURE = 'https://media.r2.dev/stores/s1/products/a.webp';
const remove = () =>
  fireEvent.click(screen.getByRole('button', { name: 'components.imageUpload.remove' }));

beforeEach(() => apiDelete.mockClear());
afterEach(cleanup);

describe('ImageUpload confirmRemove', () => {
  it('"no" sends no delete and keeps the picture', async () => {
    const confirmRemove = vi.fn(async () => false);
    const onRemove = vi.fn();
    render(
      <ImageUpload
        value={PICTURE}
        onUpload={() => {}}
        onRemove={onRemove}
        confirmRemove={confirmRemove}
      />
    );
    remove();
    await waitFor(() => expect(confirmRemove).toHaveBeenCalled());
    await Promise.resolve();
    expect(apiDelete).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it('"yes" sends one delete and clears the picture', async () => {
    const onRemove = vi.fn();
    render(
      <ImageUpload
        value={PICTURE}
        onUpload={() => {}}
        onRemove={onRemove}
        confirmRemove={async () => true}
      />
    );
    remove();
    await waitFor(() => expect(onRemove).toHaveBeenCalledTimes(1));
    expect(apiDelete).toHaveBeenCalledTimes(1);
    expect(apiDelete).toHaveBeenCalledWith('/api/v1/uploads/stores/s1/products/a.webp');
  });
});
