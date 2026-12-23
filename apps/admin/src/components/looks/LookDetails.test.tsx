// @vitest-environment jsdom
// Row 814 (brief B6): the onboarding template picker gets a details pane that shows what the card does not: the look's idea and a demo store
// link. It is not there until a look is picked, and it never repeats the card's thumbnail.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { builtLooks } from '@ebda/shared';
import { LookPicker } from './LookPicker';
import { lookDemoUrl } from './demo-url';

vi.mock('@/i18n/useT', () => ({
  useT: () => Object.assign((key: string) => key, { has: () => true }),
}));

afterEach(cleanup);
const look = builtLooks()[0]!;

describe('LookPicker details pane (B6)', () => {
  it('is not rendered before a look is picked', () => {
    render(<LookPicker value={null} onChange={() => {}} locale="en" />);
    expect(screen.queryByTestId('look-details')).toBeNull();
  });

  it('shows the idea and a demo link for the picked look, in both languages', () => {
    for (const locale of ['en', 'ar'] as const) {
      render(<LookPicker value={look.id} onChange={() => {}} locale={locale} />);
      const pane = screen.getByTestId('look-details');
      expect(pane.textContent).toContain(look.idea[locale]);
      const link = pane.querySelector('a')!;
      expect(link.getAttribute('href')).toBe(lookDemoUrl(look, locale));
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
      cleanup();
    }
  });

  it('does not repeat the card thumbnail or the card sentence', () => {
    render(<LookPicker value={look.id} onChange={() => {}} locale="en" />);
    const pane = screen.getByTestId('look-details');
    expect(pane.querySelector(`img[src="/looks/${look.id}.en.webp"]`)).toBeNull();
    expect(pane.textContent).not.toContain(look.forWhom.en);
  });

  it('the demo link is https on the store zone, with the look pinned', () => {
    const url = new URL(lookDemoUrl(look, 'ar'));
    expect(url.protocol).toBe('https:');
    expect(url.searchParams.get('look')).toBe(look.id);
    expect(url.pathname).toBe('/ar');
  });
});
