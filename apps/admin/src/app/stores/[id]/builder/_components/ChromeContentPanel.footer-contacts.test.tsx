// @vitest-environment jsdom
/**
 * G3 point 1, the editor side: Footer > "Contacts in the footer" shows what the footer shows now (the shared
 * rule until the merchant chooses), one switch per line and per social icon the shop has, and a switch writes
 * ONE theme flag into the draft.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('next-intl', () => {
  const t = Object.assign((key: string) => key, { has: () => true });
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('../../../../../lib/api', () => ({
  apiGet: vi.fn(async () => ({
    data: {
      store: {
        settings: {},
        email: 'shop@example.com',
        phone: '+20 100 123 4567',
        whatsapp: '01001234567',
        socialLinks: { instagram: 'https://instagram.com/shop' },
      },
    },
  })),
  apiPut: vi.fn(),
  apiPost: vi.fn(),
}));
vi.mock('./MediaPicker', () => ({ MediaPicker: () => null }));

import { ChromeContentPanel } from './ChromeContentPanel';

afterEach(cleanup);

const row = (flag: string) => screen.getByTestId(`footer-contact-${flag}`);
const sw = (flag: string) => within(row(flag)).getByRole('switch');

async function open(theme: Record<string, unknown> = {}) {
  const onTheme = vi.fn();
  render(
    <ChromeContentPanel
      storeId="s1"
      kind="footer"
      chrome={undefined}
      liveVersion={1}
      onChange={vi.fn()}
      theme={theme}
      onTheme={onTheme}
    />
  );
  await screen.findByTestId('footer-contacts');
  return onTheme;
}

describe('footer contact switches', () => {
  it('one row per line and per icon the shop has, set to what the footer shows now', async () => {
    await open();
    expect(sw('footerShowEmail').getAttribute('aria-checked')).toBe('true');
    // the phone is the WhatsApp number: the phone line prints it, WhatsApp is the icon
    expect(sw('footerShowPhone').getAttribute('aria-checked')).toBe('true');
    expect(sw('footerShowWhatsapp').getAttribute('aria-checked')).toBe('false');
    expect(sw('footerIconWhatsapp').getAttribute('aria-checked')).toBe('true');
    expect(sw('footerIconInstagram').getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByTestId('footer-contact-footerIconFacebook')).toBeNull();
  });

  it('a switch writes one theme flag, true or false', async () => {
    const onTheme = await open();
    fireEvent.click(sw('footerShowPhone'));
    expect(onTheme).toHaveBeenCalledWith({ footerShowPhone: false });
    fireEvent.click(sw('footerIconInstagram'));
    expect(onTheme).toHaveBeenLastCalledWith({ footerIconInstagram: false });
  });

  it('a stored choice wins, and the other rows show the true state around it', async () => {
    await open({ footerShowPhone: false });
    await waitFor(() => expect(sw('footerShowPhone').getAttribute('aria-checked')).toBe('false'));
    // phone off and the same number: the WhatsApp line comes and the icon goes
    expect(sw('footerShowWhatsapp').getAttribute('aria-checked')).toBe('true');
    expect(sw('footerIconWhatsapp').getAttribute('aria-checked')).toBe('false');
  });

  it('an icon switched off by hand stays off and brings nothing else on', async () => {
    await open({ footerIconWhatsapp: false });
    await waitFor(() =>
      expect(sw('footerIconWhatsapp').getAttribute('aria-checked')).toBe('false')
    );
    expect(sw('footerShowPhone').getAttribute('aria-checked')).toBe('true');
    expect(sw('footerShowWhatsapp').getAttribute('aria-checked')).toBe('false');
  });
});
