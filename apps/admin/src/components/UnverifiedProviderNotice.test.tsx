// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@/i18n/useT', () => ({ useT: () => (key: string) => key }));

import { UnverifiedProviderNotice } from './UnverifiedProviderNotice';

afterEach(cleanup);

// First live Bosta order (2026-12-14): the card kept saying "no recorded full test yet" after the booking.
describe('UnverifiedProviderNotice', () => {
  it('says "no recorded full test" until the store has its own live proof', () => {
    render(<UnverifiedProviderNotice />);
    expect(screen.getByTestId('unverified-provider-notice').textContent).toContain('note');
    expect(screen.queryByTestId('proven-provider-notice')).toBeNull();
  });
  it('flips to the confirmation once the store has proven it live', () => {
    render(<UnverifiedProviderNotice proven />);
    expect(screen.getByTestId('proven-provider-notice').textContent).toContain('provenNote');
    expect(screen.queryByTestId('unverified-provider-notice')).toBeNull();
  });
  it('proof wins over the pending-webhook wording (the store really settled one)', () => {
    render(<UnverifiedProviderNotice pending proven />);
    expect(screen.getByTestId('proven-provider-notice')).toBeTruthy();
  });
});
