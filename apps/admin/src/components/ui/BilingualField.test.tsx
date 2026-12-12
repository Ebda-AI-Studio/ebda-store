// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({
  useT: () => (k: string) => ({ tagAr: 'عربي', tagEn: 'English' })[k] ?? k,
}));

import { BilingualField } from './BilingualField';

afterEach(cleanup);

const side = (value = '') => ({ value, onChange: () => {} });

describe('BilingualField (B7.2)', () => {
  it('puts the primary language first and each input sets its own lang + dir', () => {
    render(<BilingualField label="اسم المنتج" primary="ar" ar={side('قميص')} en={side('Shirt')} />);
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(inputs.map(i => i.getAttribute('lang'))).toEqual(['ar', 'en']);
    expect(inputs.map(i => i.getAttribute('dir'))).toEqual(['rtl', 'ltr']);
    expect(inputs.map(i => i.value)).toEqual(['قميص', 'Shirt']);
  });

  it('flips the order for an English-first store', () => {
    render(<BilingualField label="Product name" primary="en" ar={side()} en={side()} />);
    const inputs = screen.getAllByRole('textbox');
    expect(inputs.map(i => i.getAttribute('lang'))).toEqual(['en', 'ar']);
    expect(inputs.map(i => i.getAttribute('dir'))).toEqual(['ltr', 'rtl']);
  });

  it('is one labelled group: the group label + the language tag name each input', () => {
    render(<BilingualField label="الوصف" primary="ar" ar={side()} en={side()} />);
    const group = screen.getByRole('group', { name: 'الوصف' });
    expect(group).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'الوصف عربي' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'الوصف English' })).toBeTruthy();
    // The tags read «عربي» / «English» whatever the UI language is.
    expect(screen.getByText('عربي')).toBeTruthy();
    expect(screen.getByText('English')).toBeTruthy();
  });

  it('renders the AI helper once, in the label row, and one textarea per language when multiline', () => {
    const { container } = render(
      <BilingualField
        label="الوصف"
        primary="ar"
        multiline
        ar={side()}
        en={side()}
        assist={<button type="button">ترجم</button>}
      />
    );
    expect(screen.getAllByText('ترجم')).toHaveLength(1);
    expect(container.querySelectorAll('textarea')).toHaveLength(2);
    expect(container.querySelectorAll('input')).toHaveLength(0);
  });

  it('writes each side through its own onChange', () => {
    const onAr = vi.fn();
    const onEn = vi.fn();
    render(
      <BilingualField
        label="اسم المنتج"
        primary="ar"
        ar={{ value: '', onChange: onAr }}
        en={{ value: '', onChange: onEn }}
      />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم المنتج English' }), {
      target: { value: 'Shirt' },
    });
    expect(onEn).toHaveBeenCalledWith('Shirt');
    expect(onAr).not.toHaveBeenCalled();
  });

  it('shows a counter only for a side with a maxLength, and an error as an alert', () => {
    render(
      <BilingualField
        label="عنوان جوجل"
        primary="ar"
        error="لازم تكتب العنوان"
        ar={{ value: 'abc', onChange: () => {}, maxLength: 70 }}
        en={side()}
      />
    );
    expect(screen.getByText('3 / 70')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('لازم تكتب العنوان');
  });

  it("lays each side out in its own direction, so the tag sits at the start of that side's text", () => {
    const { container } = render(
      <BilingualField label="الوصف" primary="ar" ar={side()} en={side()} />
    );
    const dirs = Array.from(container.querySelectorAll('[data-side]')).map(el =>
      el.querySelector('.relative')!.getAttribute('dir')
    );
    expect(dirs).toEqual(['rtl', 'ltr']);
  });
});
