// @vitest-environment jsdom
/** Both sizes announce themselves; the compact one still says something when the error brought no message. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: (ns: string) => (k: string) => `${ns}.${k}` }));

import { ErrorState } from './ErrorState';

afterEach(cleanup);

describe('ErrorState', () => {
  it('compact: an alert with a fallback text and a retry that does not submit', () => {
    const onRetry = vi.fn();
    render(<ErrorState compact message="" onRetry={onRetry} />);
    expect(screen.getByRole('alert').textContent).toContain('components.errorState.defaultTitle');
    const retry = screen.getByRole('button');
    expect(retry.getAttribute('type')).toBe('button');
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalled();
  });

  it('page size is an alert too', () => {
    render(<ErrorState message="boom" />);
    expect(screen.getByRole('alert').textContent).toContain('boom');
  });
});
