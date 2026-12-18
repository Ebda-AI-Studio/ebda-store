// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toggle } from './Toggle';

afterEach(cleanup);

describe('Toggle (register 750 / 3352: switches under 44 px)', () => {
  it('the switch itself is a 44 x 44 px target on every screen width; the 24 px track is drawn inside it', () => {
    render(<Toggle checked={false} onChange={() => {}} label="Allow" />);
    const sw = screen.getByRole('switch', { name: 'Allow' });
    expect(sw.className).toContain('h-11');
    expect(sw.className).toContain('w-11');
    // not only on a phone
    expect(sw.className).not.toMatch(/max-sm:before/);
    const track = sw.querySelector('[data-switch-track]');
    expect(track?.className).toContain('h-6');
  });

  it('takes its full 44 px of row height: no negative margin, so stacked switches never share a hit area', () => {
    render(<Toggle checked={false} onChange={() => {}} label="Allow" />);
    const sw = screen.getByRole('switch', { name: 'Allow' });
    expect(sw.className).not.toMatch(/(^|\s)-m[a-z]?-/);
  });

  it('still toggles, reports state, and ignores a click while disabled', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Toggle checked={false} onChange={onChange} label="Allow" />);
    const sw = screen.getByRole('switch', { name: 'Allow' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<Toggle checked onChange={onChange} label="Allow" disabled />);
    onChange.mockClear();
    fireEvent.click(screen.getByRole('switch', { name: 'Allow' }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
