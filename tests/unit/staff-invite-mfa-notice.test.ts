/** AUTH-PASSKEY-1 (Ruling MFA-CUTOVER-1): a newly invited staff member is told, in ar+en, that two-factor is required. */
import { describe, it, expect } from 'vitest';
import { staffInviteTemplate } from '@api/services/email-templates/staff-invite';

const data = {
  name: 'Sara',
  storeName: 'Shop',
  email: 's@example.com',
  loginUrl: 'https://store.ebda.app/login',
  acceptUrl: 'https://store.ebda.app/accept',
  expiresInMinutes: 1440,
} as never;

describe('staff invite email states the two-factor requirement', () => {
  it('en and ar', () => {
    expect(staffInviteTemplate.en(data, '')).toMatch(/two-factor/);
    expect(staffInviteTemplate.ar(data, '')).toContain('تحقق بخطوتين');
  });
});

describe('staff invite email says hours, never minutes (row 3355)', () => {
  const withLink = {
    name: 'Sara',
    storeName: 'Shop',
    email: 's@example.com',
    loginUrl: 'https://store.ebda.app/login',
    setPasswordUrl: 'https://store.ebda.app/reset-password?t=1',
    expiresInMinutes: 72 * 60,
  } as never;
  it('en and ar state the lifetime in hours', () => {
    const en = staffInviteTemplate.en(withLink, '');
    const ar = staffInviteTemplate.ar(withLink, '');
    expect(en).toContain('expires in 72 hours');
    expect(en).not.toMatch(/\d+ minutes/);
    expect(ar).toContain('72 ساعة');
    expect(ar).not.toContain('دقيقة');
  });
});
