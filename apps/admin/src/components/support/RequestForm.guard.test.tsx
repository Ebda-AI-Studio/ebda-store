// @vitest-environment jsdom
/** A typed support message is protected by the unsaved-changes guard until it is sent. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { apiPost } = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiPost }));
const { requestConfirm } = vi.hoisted(() => ({ requestConfirm: vi.fn() }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm }));
vi.mock('@/i18n/useT', () => ({ useT: () => (k: string) => k }));

import { act } from '@testing-library/react';
import { RequestForm } from './RequestForm';
import { ContactEbdaDialog, openContactEbda } from './ContactEbdaDialog';
import { hasUnsavedChanges, registerUnsavedGuard } from '@/hooks/unsaved-navigation';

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

  it('another dirty form on the page does not make an untouched request ask before closing', () => {
    const unregister = registerUnsavedGuard(() => ({
      object: 'shop name',
      consequence: 'lost',
      confirmLabel: 'leave',
    }));
    const onCancel = vi.fn();
    requestConfirm.mockClear();
    render(<RequestForm mode="slug" onDone={() => {}} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(requestConfirm).not.toHaveBeenCalled();
    unregister();
  });

  it('the support dialog closes at once when its own form is untouched, even beside another dirty form', async () => {
    const unregister = registerUnsavedGuard(() => ({
      object: 'product',
      consequence: 'lost',
      confirmLabel: 'leave',
    }));
    requestConfirm.mockClear();
    render(<ContactEbdaDialog storeId="s1" />);
    act(() => openContactEbda());
    await screen.findByRole('dialog');
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(requestConfirm).not.toHaveBeenCalled();

    act(() => openContactEbda());
    await screen.findByRole('dialog');
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'my own text' } });
    requestConfirm.mockResolvedValueOnce(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(requestConfirm).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('dialog')).toBeTruthy();
    unregister();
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
