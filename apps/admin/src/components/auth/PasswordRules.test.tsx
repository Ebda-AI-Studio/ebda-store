// @vitest-environment jsdom
/** UIUX B1.5: live password rules. Aa1!aaaa turns all four rows met without a submit; unmet rows turn failed only after a failed submit. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

const locale = vi.hoisted(() => ({ value: 'en' }));
vi.mock('next-intl', () => ({ useLocale: () => locale.value }));
vi.mock('@/i18n/useT', () => ({
  useT: (ns?: string) => (key: string) => `${ns ? `${ns}.` : ''}${key}`,
}));

import { passwordRuleResults } from '@ebda/shared';
import { PasswordField, PasswordRules } from './PasswordRules';
import { isStrongPassword } from '../../lib/onboarding-validation';

const SHARED_RULE_COUNT = passwordRuleResults('').length;
const states = () =>
  Array.from(document.querySelectorAll('[data-rule]')).map(li => li.getAttribute('data-state'));

afterEach(cleanup);

describe('the admin checklist IS the shared policy list', () => {
  it('renders exactly the shared rules (5), by id, in policy order, however the page is built', () => {
    render(<PasswordRules id="r" password="" submitted={false} />);
    const ids = Array.from(document.querySelectorAll('[data-rule]')).map(li =>
      li.getAttribute('data-rule')
    );
    expect(ids).toEqual(passwordRuleResults('').map(r => r.rule.id));
    expect(ids).toHaveLength(SHARED_RULE_COUNT);
    expect(SHARED_RULE_COUNT).toBe(5);
  });

  it('uses the shared labels, English and Egyptian Arabic (no admin-only copy of them)', () => {
    render(<PasswordRules id="r" password="" submitted={false} />);
    const labels = passwordRuleResults('').map(r => r.rule.en);
    for (const label of labels) expect(screen.getByText(label)).toBeTruthy();
    cleanup();
    locale.value = 'ar';
    render(<PasswordRules id="r" password="" submitted={false} />);
    for (const { rule } of passwordRuleResults('')) expect(screen.getByText(rule.ar)).toBeTruthy();
    locale.value = 'en';
  });

  it('agrees with isStrongPassword: every row met <=> strong', () => {
    for (const pw of [
      'Aa1!aaaa',
      'weak',
      'Aa1!aaa',
      'aa1!aaaa',
      'AA1!AAAA',
      'Aaa!aaaa',
      'Aa1aaaaa',
    ]) {
      cleanup();
      render(<PasswordRules id="r" password={pw} submitted={false} />);
      const all = states().every(s => s === 'met');
      expect(all).toBe(isStrongPassword(pw));
    }
  });
});

describe('PasswordRules', () => {
  it('shows five muted pending rows for an empty field, never red while typing', () => {
    render(<PasswordRules id="r" password="" submitted={false} />);
    expect(states()).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);
    expect(document.querySelector('.text-destructive-ink')).toBeNull();
    // the live region is the polite status line; the list is described by the input via the wrapper id
    expect(document.getElementById('r')).toBeTruthy();
    expect(document.querySelector('[aria-live="polite"]')).toBeTruthy();
  });

  it('typing Aa1!aaaa turns all five rows to met without a submit', () => {
    function Harness() {
      const [v, setV] = useState('');
      return (
        <>
          <PasswordField
            id="p"
            label="pw"
            value={v}
            onChange={e => setV(e.target.value)}
            aria-describedby="r"
          />
          <PasswordRules id="r" password={v} submitted={false} />
        </>
      );
    }
    render(<Harness />);
    fireEvent.change(screen.getByLabelText('pw'), { target: { value: 'Aa' } });
    expect(states()).toEqual(['pending', 'met', 'met', 'pending', 'pending']);
    fireEvent.change(screen.getByLabelText('pw'), { target: { value: 'Aa1!aaaa' } });
    expect(states()).toEqual(['met', 'met', 'met', 'met', 'met']);
    expect(screen.getByLabelText('pw').getAttribute('aria-describedby')).toBe('r');
  });

  it('after a failed submit the unmet rows turn failed (red + X) and the met ones stay met', () => {
    render(<PasswordRules id="r" password="abcdefgh" submitted />);
    expect(states()).toEqual(['met', 'failed', 'met', 'failed', 'failed']);
    expect(document.querySelectorAll('.text-destructive-ink')).toHaveLength(3);
  });

  it('the show / hide button sits at the logical end: the wrapper is not forced LTR, only the input is; padding follows the locale', () => {
    render(<PasswordField id="p" label="pw" />);
    const input = screen.getByLabelText('pw');
    expect(input.getAttribute('dir')).toBe('ltr');
    expect(input.parentElement?.getAttribute('dir')).toBeNull();
    expect(input.className).toContain('pe-12');
    cleanup();
    locale.value = 'ar';
    render(<PasswordField id="p" label="pw" />);
    expect(screen.getByLabelText('pw').className).toContain('ps-12');
    locale.value = 'en';
  });

  it('the show / hide button toggles the input type and its label', () => {
    render(<PasswordField id="p" label="pw" defaultValue="x" />);
    const input = screen.getByLabelText('pw') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: 'auth.passwordRules.show' }));
    expect(input.type).toBe('text');
    expect(screen.getByRole('button', { name: 'auth.passwordRules.hide' })).toBeTruthy();
  });
});
