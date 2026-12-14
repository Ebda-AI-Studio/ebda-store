/** QA 2026-12-14: the Arabic staff invite form showed the browser's English "Please fill out this field." bubble. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inviteFormErrors } from '../../apps/admin/src/lib/invite-form-errors';

const msg = { required: 'REQ', emailInvalid: 'BAD' };

describe('staff invite form validation', () => {
  it('an empty form errors every field with OUR message', () => {
    expect(inviteFormErrors({ email: '', firstName: ' ', lastName: '' }, msg)).toEqual({
      email: 'REQ',
      firstName: 'REQ',
      lastName: 'REQ',
    });
  });
  it('a malformed email says so; a complete form passes', () => {
    expect(inviteFormErrors({ email: 'nope', firstName: 'A', lastName: 'B' }, msg)).toEqual({
      email: 'BAD',
    });
    expect(inviteFormErrors({ email: 'a@b.co', firstName: 'A', lastName: 'B' }, msg)).toEqual({});
  });
  it('the page form is noValidate (no native English bubble) and both languages carry the messages', () => {
    const page = readFileSync(
      join(__dirname, '../../apps/admin/src/app/stores/[id]/staff/page.tsx'),
      'utf8'
    );
    expect(page).toContain('<form onSubmit={handleInvite} noValidate>');
    for (const l of ['en', 'ar']) {
      const m = JSON.parse(
        readFileSync(join(__dirname, `../../apps/admin/src/i18n/messages/${l}.json`), 'utf8')
      );
      expect(m.staff.addModal.fieldRequired).toBeTruthy();
      expect(m.staff.addModal.emailInvalid).toBeTruthy();
    }
  });
});
