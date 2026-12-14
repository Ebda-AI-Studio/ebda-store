// @vitest-environment jsdom
/** UIUX B1.2: the lockup is one line (nowrap), mark + product name, no studio name, links to the marketing site. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

const locale = vi.hoisted(() => ({ value: 'ar' }));
vi.mock('next-intl', () => ({ useLocale: () => locale.value }));
vi.mock('next/image', () => ({ default: () => <span data-mark /> }));

import { SignInBrand } from './SignInBrand';

afterEach(cleanup);

describe('SignInBrand lockup', () => {
  it('Arabic: «ابدأ ستور» on one nowrap line, no studio name', () => {
    const { getByTestId } = render(<SignInBrand />);
    const a = getByTestId('auth-lockup');
    expect(a.className).toContain('whitespace-nowrap');
    expect(a.textContent).toBe('ابدأ ستور');
    expect(a.getAttribute('href')).toMatch(/^https:\/\/ebda\.app/);
    expect(a.querySelectorAll('[data-mark]')).toHaveLength(2);
  });
  it('English and Chat names; an unresolved product names no product (mark and reserved width only)', () => {
    locale.value = 'en';
    const en = render(<SignInBrand product="chat" />);
    expect(en.getByTestId('auth-lockup').textContent).toBe('Ebda Chat');
    cleanup();
    const pending = render(<SignInBrand product={null} />);
    const lockup = pending.getByTestId('auth-lockup');
    expect(lockup.textContent).toBe('');
    expect(lockup.querySelector('span[aria-hidden="true"]')).not.toBeNull();
    expect(lockup.className).toContain('whitespace-nowrap');
    locale.value = 'ar';
  });
});
