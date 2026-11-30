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
