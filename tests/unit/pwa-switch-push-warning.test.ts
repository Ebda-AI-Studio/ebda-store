/**
 * F4 (review of #938): switching the phone app off unregisters the worker, and that drops every customer's push subscription;
 * switching it on again does not bring them back. The merchant is told so, in plain words, in Arabic and English, at the switch.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const admin = (p: string) => readFileSync(join(__dirname, '..', '..', 'apps', 'admin', p), 'utf8');

describe('the phone app switch warns about notifications', () => {
  it('the worker really is removed while the app is off (the premise of the warning)', () => {
    const sw = readFileSync(
      join(__dirname, '..', '..', 'apps', 'web', 'src', 'lib', 'pwa', 'sw-source.ts'),
      'utf8'
    );
    expect(sw).toMatch(/unregister\(\)/);
  });
  it('both languages have the sentence, and the page shows it next to the switch', () => {
    const ar = JSON.parse(admin('src/i18n/messages/ar.json')).pwa.actions.offWarning as string;
    const en = JSON.parse(admin('src/i18n/messages/en.json')).pwa.actions.offWarning as string;
    expect(ar).toMatch(/إشعارات/);
    expect(en).toMatch(/notifications/);
    const page = admin('src/app/stores/[id]/pwa/page.tsx');
    expect(
      page.slice(page.indexOf('role="switch"') - 900, page.indexOf('role="switch"'))
    ).toContain("tActions('offWarning')");
  });
});
