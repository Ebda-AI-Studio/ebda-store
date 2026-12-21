// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RowCheckbox } from './RowCheckbox';

afterEach(cleanup);

describe('RowCheckbox (register 3352)', () => {
  it('the tap area around the 20 px box is at least 44 x 44', () => {
    render(<RowCheckbox checked={false} onChange={() => {}} ariaLabel="pick" />);
    const label = screen.getByLabelText('pick').closest('label')!;
    expect(label.className).toContain('min-h-11');
    expect(label.className).toContain('min-w-11');
  });

  it('uses a 48 px one-handed target without enlarging the 20 px glyph', () => {
    render(<RowCheckbox checked={false} onChange={() => {}} ariaLabel="pick" oneHanded />);
    const input = screen.getByRole('checkbox', { name: 'pick' });
    const label = input.closest('label')!;
    expect(label.className).toContain('min-h-12');
    expect(label.className).toContain('min-w-12');
    expect(label.className).not.toMatch(/(?:^|\s)-m[xysetblr]?-/);
    expect(label.hasAttribute('data-tap48')).toBe(true);
    expect(input.className).toContain('h-5 w-5');
  });

  it('a tap on the label toggles the box and does not open the row', () => {
    const onChange = vi.fn();
    const row = vi.fn();
    render(
      <div onClick={row}>
        <RowCheckbox checked={false} onChange={onChange} ariaLabel="pick" stopPropagation />
      </div>
    );
    fireEvent.click(screen.getByLabelText('pick').closest('label')!);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(row).not.toHaveBeenCalled();
  });
});
