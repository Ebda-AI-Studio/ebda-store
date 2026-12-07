// @vitest-environment jsdom
/** A typed support message is protected by the unsaved-changes guard until it is sent. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiPost }));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { RequestForm } from './RequestForm';
import { hasUnsavedChanges } from '@/hooks/unsaved-navigation';

afterEach(() => cleanup());

describe('RequestForm unsaved-changes guard', () => {
  it('is clean when untouched, dirty once typed, clean again once sent', async () => {
    apiPost.mockResolvedValue({ data: {}, error: null });
    render(<RequestForm mode="appeal" storeId="s1" onDone={() => {}} />);
    expect(hasUnsavedChanges()).toBe(false);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'please look again' } });
    await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(hasUnsavedChanges()).toBe(false));
  });
});
