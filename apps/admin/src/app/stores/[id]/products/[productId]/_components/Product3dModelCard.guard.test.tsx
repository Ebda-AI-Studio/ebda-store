// @vitest-environment jsdom
/**
 * The 3D model card warns before leaving while typed alt text is unsaved. A USDZ upload changes the model, not the typed text:
 * it must not count as "saved".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '@ebda/ui';

const api = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  adminUiLocale: () => 'en',
  getApiUrl: () => 'http://api.test',
}));
vi.mock('../../../../../../lib/api', () => api);
vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string) => k,
}));
vi.mock('@/hooks/useConfirm', () => ({
  useConfirm: () => async () => true,
  requestConfirm: vi.fn(async () => true),
}));
vi.mock('../../../../../../hooks/useFeatures', () => ({
  useFeatures: () => ({ isEnabled: () => true, isLoading: false }),
}));
vi.mock('../../../../../../components/ImageUpload', () => ({ ImageUpload: () => null }));
vi.mock('../../../../../../components/ColorField', () => ({ ColorField: () => null }));
vi.mock('../../../../../../components/support/ContactEbdaDialog', () => ({
  ContactEbdaButton: () => null,
}));
vi.mock('@ebda/shared', async orig => ({
  ...(await orig<typeof import('@ebda/shared')>()),
  validateUsdz: () => ({ ok: true }),
}));

import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';
import { Product3dModelCard } from './Product3dModelCard';

const MODEL = {
  modelUrl: 'https://cdn.test/m.glb',
  modelBytes: 1000,
  usdzUrl: null,
  usdzBytes: null,
  posterUrl: null,
  altText: 'saved alt',
  altTextAr: null,
  arEnabled: true,
  materials: [],
  gltfVariants: [],
  stats: { vertices: 10 },
  bindings: [],
};

class FakeXhr {
  status = 200;
  timeout = 0;
  withCredentials = false;
  responseText = JSON.stringify({ data: { usdzUrl: 'https://cdn.test/m.usdz', usdzBytes: 500 } });
  upload = { addEventListener: () => {} };
  private handlers: Record<string, () => void> = {};
  addEventListener(n: string, f: () => void) {
    this.handlers[n] = f;
  }
  open() {}
  setRequestHeader() {}
  send() {
    setTimeout(() => this.handlers.load?.(), 0);
  }
}

beforeEach(() => {
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  api.apiGet.mockResolvedValue({ data: { model: MODEL, options: [] }, error: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Product3dModelCard unsaved-changes guard', () => {
  it('keeps typed alt text unsaved after a USDZ upload', async () => {
    render(
      <ToastProvider>
        <Product3dModelCard storeId="s1" productId="p1" />
      </ToastProvider>
    );
    const alt = (await screen.findByLabelText('altText')) as HTMLInputElement;
    expect(hasUnsavedChanges()).toBe(false);

    fireEvent.change(alt, { target: { value: 'typed, not saved' } });
    await waitFor(() => expect(hasUnsavedChanges()).toBe(true));

    const usdz = screen.getByLabelText('chooseUsdz') as HTMLInputElement;
    const file = new File([new Uint8Array([80, 75, 3, 4])], 'm.usdz');
    fireEvent.change(usdz, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText('removeUsdz')).toBeTruthy());
    expect(alt.value).toBe('typed, not saved');
    expect(hasUnsavedChanges()).toBe(true);
  });
});

describe('Product3dModelCard kept original', () => {
  // It ran straight on from "1 materials", with nothing between the two, in both languages.
  it('says the original is kept on its own line', async () => {
    api.apiGet.mockResolvedValue({
      data: { model: { ...MODEL, stats: { vertices: 10, originalBytes: 2000 } }, options: [] },
      error: null,
    });
    render(
      <ToastProvider>
        <Product3dModelCard storeId="s1" productId="p1" />
      </ToastProvider>
    );
    const line = await screen.findByText('originalKept');
    expect(line.textContent).toBe('originalKept');
    expect(line.className.split(/\s+/)).toContain('block');
  });
});
