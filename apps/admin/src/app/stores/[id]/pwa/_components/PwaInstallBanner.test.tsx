// @vitest-environment jsdom
/** The merchant's switch for the shop's no-internet notice (SMALL-THREE-1222). */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PwaInstallBanner } from './PwaInstallBanner';
import { DEFAULT_SETTINGS } from './types';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));

afterEach(cleanup);

const toggle = () => screen.getByRole('checkbox', { name: 'offlineNotice.title' });

describe('no-internet notice switch', () => {
  it('is on by default and switches offlineEnabled off', () => {
    const onChange = vi.fn();
    render(<PwaInstallBanner settings={DEFAULT_SETTINGS} pwaEnabled onChange={onChange} />);
    expect((toggle() as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle());
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_SETTINGS, offlineEnabled: false });
  });

  it('cannot be changed while the phone app is off', () => {
    render(<PwaInstallBanner settings={DEFAULT_SETTINGS} pwaEnabled={false} onChange={vi.fn()} />);
    expect((toggle() as HTMLInputElement).disabled).toBe(true);
  });
});
