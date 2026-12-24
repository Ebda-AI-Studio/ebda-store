// @vitest-environment jsdom
/** Row 3983: nothing in a shop or in admin lets anyone enter a birthday, so the birthday bonus has no control and is never saved. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PointEarningForm } from './PointEarningForm';
import { DEFAULT_SETTINGS, settingsToSave } from './types';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));
afterEach(cleanup);

describe('birthday bonus', () => {
  it('has no field, and the other earning fields stay', () => {
    render(<PointEarningForm settings={DEFAULT_SETTINGS} disabled={false} onChange={() => {}} />);
    expect(screen.queryByText('birthdayBonus')).toBeNull();
    expect(screen.getAllByRole('spinbutton')).toHaveLength(4);
  });
  it('is left out of the save, so a stored value stays as it is', () => {
    const body = settingsToSave({ ...DEFAULT_SETTINGS, birthdayBonus: 900, signupBonus: 7 });
    expect(body).not.toHaveProperty('birthdayBonus');
    expect(body.signupBonus).toBe(7);
  });
});
