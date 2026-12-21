/**
 * Row 3638: the signup welcome mail records what happened (sent / failed + when) on the subscriber row, so a lost mail is visible in the
 * admin Newsletter list. The service never throws, and a failed record never changes the outcome.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sendWelcome: vi.fn(),
  updateMany: vi.fn(),
  storeWriter: vi.fn(),
  warn: vi.fn(),
}));
vi.mock('@api/services/email.service', () => ({ EmailService: { sendWelcome: h.sendWelcome } }));
vi.mock('@api/lib/repo-factory', () => ({ storeWriter: h.storeWriter }));
vi.mock('@api/lib/logger', () => ({
  default: { warn: h.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { sendAndRecordNewsletterWelcome } from '@api/services/newsletter-welcome.service';
import { EmailSendError } from '@api/services/mail-transport';

beforeEach(() => {
  h.sendWelcome.mockReset();
  h.updateMany.mockReset();
  h.warn.mockReset();
  h.storeWriter.mockReset();
  h.storeWriter.mockResolvedValue({ newsletterSubscriber: { updateMany: h.updateMany } });
});

describe('sendAndRecordNewsletterWelcome', () => {
  it('a delivered welcome mail is recorded as sent for that store and address', async () => {
    h.sendWelcome.mockResolvedValue(undefined);
    expect(await sendAndRecordNewsletterWelcome('s1', 'a@b.co', 'ar')).toBe('sent');
    expect(h.sendWelcome).toHaveBeenCalledWith('s1', { email: 'a@b.co', name: '' }, 'ar');
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { storeId: 's1', email: 'a@b.co' },
      data: { welcomeEmailStatus: 'sent', welcomeEmailAt: expect.any(Date) },
    });
  });
  it('a rejected send is recorded as failed (it used to be only a log line) and does not throw', async () => {
    h.sendWelcome.mockRejectedValue(new Error('resend 500'));
    expect(await sendAndRecordNewsletterWelcome('s1', 'a@b.co', undefined)).toBe('failed');
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { storeId: 's1', email: 'a@b.co' },
      data: { welcomeEmailStatus: 'failed', welcomeEmailAt: expect.any(Date) },
    });
    expect(h.warn).toHaveBeenCalled();
  });
  it('a suppressed recipient (bounce / complaint list) is recorded as skipped, not sent and not failed (review of #1585)', async () => {
    h.sendWelcome.mockRejectedValue(new EmailSendError('E_RECIPIENT_SUPPRESSED', 'suppressed'));
    expect(await sendAndRecordNewsletterWelcome('s1', 'a@b.co', 'en')).toBe('skipped');
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { storeId: 's1', email: 'a@b.co' },
      data: { welcomeEmailStatus: 'skipped', welcomeEmailAt: expect.any(Date) },
    });
    expect(h.warn).not.toHaveBeenCalled(); // routine, not a failure
  });
  it('a failing record never throws and keeps the real outcome', async () => {
    h.sendWelcome.mockResolvedValue(undefined);
    h.updateMany.mockRejectedValue(new Error('do down'));
    expect(await sendAndRecordNewsletterWelcome('s1', 'a@b.co', 'en')).toBe('sent');
    h.storeWriter.mockRejectedValue(new Error('no writer'));
    h.sendWelcome.mockRejectedValue(new Error('x'));
    expect(await sendAndRecordNewsletterWelcome('s1', 'a@b.co', 'en')).toBe('failed');
  });
});

describe('a placeholder address (.invalid) is skipped, never sent (review of #1585)', () => {
  it('records skipped and does not even call the mailer', async () => {
    expect(await sendAndRecordNewsletterWelcome('s1', 'guest@wa.placeholder.invalid', 'en')).toBe(
      'skipped'
    );
    expect(h.sendWelcome).not.toHaveBeenCalled();
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { storeId: 's1', email: 'guest@wa.placeholder.invalid' },
      data: { welcomeEmailStatus: 'skipped', welcomeEmailAt: expect.any(Date) },
    });
  });
});
