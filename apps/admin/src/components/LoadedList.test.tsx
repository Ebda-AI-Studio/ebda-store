// @vitest-environment jsdom
/** A list that could not be read is not an empty list (register row 4204). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 's1' }) }));
vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));

import { LoadedList } from './LoadedList';

afterEach(cleanup);

const show = (error: string | null, hasRows: boolean, onRetry = () => {}) =>
  render(
    <LoadedList error={error} onRetry={onRetry} hasRows={hasRows}>
      <p>the list or its empty text</p>
    </LoadedList>
  );

describe('LoadedList', () => {
  it('a failed load with no rows shows only the error and its retry', () => {
    const onRetry = vi.fn();
    show('slow down', false, onRetry);
    expect(screen.getByRole('alert').textContent).toContain('slow down');
    expect(screen.queryByText('the list or its empty text')).toBeNull();
    fireEvent.click(screen.getByText('defaultRetry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('rows from an earlier load stay on screen under the error', () => {
    show('slow down', true);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('the list or its empty text')).toBeTruthy();
  });

  it('a failure without a message is still a failure', () => {
    show('', false);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('the list or its empty text')).toBeNull();
  });

  it('a load that worked shows the list, or its empty text, and no error', () => {
    show(null, false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('the list or its empty text')).toBeTruthy();
  });
});
