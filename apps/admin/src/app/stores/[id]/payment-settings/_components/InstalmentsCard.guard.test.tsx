// @vitest-environment jsdom
/** Typed instalment settings are protected by the unsaved-changes guard until saved. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiGet, apiPut } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }));
vi.mock('../../../../../lib/api', () => ({ apiGet, apiPut }));
// one stable function: the card reloads its values whenever `t` changes identity
const { t } = vi.hoisted(() => ({ t: (k: string) => k }));
vi.mock('@/i18n/useT', () => ({ useT: () => t }));

import { InstalmentsCard } from './InstalmentsCard';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

afterEach(() => cleanup());

describe('InstalmentsCard unsaved-changes guard', () => {
  it('is clean after loading, dirty once a field is typed, clean again after a save', async () => {
    apiGet.mockResolvedValue({ data: { store: { settings: {} } }, error: null });
    apiPut.mockResolvedValue({ data: {}, error: null });
    render(<InstalmentsCard storeId="s1" />);
    await waitFor(() => expect(apiGet).toHaveBeenCalled());
    expect(hasUnsavedChanges()).toBe(false);
    const fields = screen.getAllByRole('textbox');
    fireEvent.change(fields[0]!, { target: { value: 'Valu' } });
    await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
    fireEvent.click(screen.getAllByRole('button')[0]!);
    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
  });
});
