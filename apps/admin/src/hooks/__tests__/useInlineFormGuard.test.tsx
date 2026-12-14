// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
vi.mock('@/hooks/useConfirm', () => ({ requestConfirm: vi.fn() }));

import { useInlineFormGuard } from '../useInlineFormGuard';
import { hasUnsavedChanges } from '../unsaved-navigation';

let markClean: () => void = () => {};
function Probe({ open, value, scope }: { open: boolean; value: unknown; scope?: string | null }) {
  markClean = useInlineFormGuard(open, value, scope ?? null).markClean;
  return null;
}
afterEach(() => cleanup());

describe('useInlineFormGuard', () => {
  it('is clean while closed or untouched, dirty once the value differs', () => {
    const { rerender } = render(<Probe open={false} value={{ n: '' }} />);
    expect(hasUnsavedChanges()).toBe(false);
    rerender(<Probe open value={{ n: '' }} />);
    expect(hasUnsavedChanges()).toBe(false);
    rerender(<Probe open value={{ n: 'x' }} />);
    expect(hasUnsavedChanges()).toBe(true);
    rerender(<Probe open={false} value={{ n: '' }} />);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('re-baselines when the edited record changes (edit A then edit B is not dirty)', () => {
    const { rerender } = render(<Probe open value={{ n: 'A' }} scope="a" />);
    rerender(<Probe open value={{ n: 'B' }} scope="b" />);
    expect(hasUnsavedChanges()).toBe(false);
    rerender(<Probe open value={{ n: 'B2' }} scope="b" />);
    expect(hasUnsavedChanges()).toBe(true);
  });

  it('markClean releases the guard after a save', () => {
    const { rerender } = render(<Probe open value={{ n: '' }} />);
    rerender(<Probe open value={{ n: 'x' }} />);
    expect(hasUnsavedChanges()).toBe(true);
    act(() => markClean());
    expect(hasUnsavedChanges()).toBe(false);
  });
});
