// @vitest-environment jsdom
/** A typed support message is protected by the unsaved-changes guard until it is sent. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiPost }));
const { requestConfirm } = vi.hoisted(() => ({ requestConfirm: vi.fn() }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm }));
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

  it('Cancel with nothing typed closes at once; with typed text it asks first and keeps the text on Stay', async () => {
    const onCancel = vi.fn();
    render(<RequestForm mode="appeal" storeId="s1" onDone={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(requestConfirm).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'please look again' } });
    await waitFor(() => expect(hasUnsavedChanges()).toBe(true));
    requestConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await waitFor(() => expect(requestConfirm).toHaveBeenCalledTimes(1));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('please look again');

    requestConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(2));
  });
});
