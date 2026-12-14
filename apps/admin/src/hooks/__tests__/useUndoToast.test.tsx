// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
const addToast = vi.fn();
vi.mock('@ebda/ui', () => ({ useToast: () => ({ addToast }) }));
const apiPost = vi.fn();
vi.mock('@/lib/api', () => ({ apiPost: (...a: unknown[]) => apiPost(...a) }));

import { useUndoToast } from '../useUndoToast';

afterEach(() => {
  cleanup();
  addToast.mockReset();
  apiPost.mockReset();
});

async function pressUndo(onRestored = vi.fn()) {
  const { result } = renderHook(() => useUndoToast());
  result.current.undoableDelete({
    title: 'Deleted',
    name: 'Medjool',
    restoreEndpoint: '/api/v1/stores/s1/products/p1/restore',
    onRestored,
  });
  const toast = addToast.mock.calls[0][0];
  toast.action.onClick();
  await new Promise(r => setTimeout(r, 0));
  return { toast, onRestored };
}

describe('useUndoToast', () => {
  it('Undo posts to the restore endpoint, confirms, and reloads the list', async () => {
    apiPost.mockResolvedValue({ data: {} });
    const { toast, onRestored } = await pressUndo();
    expect(toast.duration).toBe(8000);
    expect(apiPost).toHaveBeenCalledWith('/api/v1/stores/s1/products/p1/restore');
    expect(addToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'restoredTitle' }));
    expect(onRestored).toHaveBeenCalled();
  });

  it("a refused Undo shows the API's own reason (SKU taken, plan limit), not a generic retry hint", async () => {
    apiPost.mockResolvedValue({ error: { message: 'Another product now uses the SKU MJ-1.' } });
    const { onRestored } = await pressUndo();
    expect(addToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'error', message: 'Another product now uses the SKU MJ-1.' })
    );
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('falls back to the generic sentence when the API sent no text', async () => {
    apiPost.mockResolvedValue({ error: { message: '' } });
    await pressUndo();
    expect(addToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'error', message: 'failedBody' })
    );
  });
});
