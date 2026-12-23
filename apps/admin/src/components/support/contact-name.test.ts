/**
 * Register 3917: the support door has one name. Messages tell people to use it by name, so the account menu must say the same words
 * as the dialog it opens.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import ar from '../../i18n/messages/ar.json';
import en from '../../i18n/messages/en.json';

describe('the name of the support door', () => {
  it.each([
    ['en', en, 'Contact Ebda Store'],
    ['ar', ar, 'كلّم ابدأ ستور'],
  ])('%s: the account menu and the dialog use one name', (_locale, messages, name) => {
    expect(messages.components.adminLayout.accountMenu.contact).toBe(name);
    expect(JSON.stringify(messages)).not.toMatch(/talk to ebda store/i);
  });

  it.each([
    '../../../../api/src/services/billing/go-live-gate.ts',
    '../../../../../packages/shared/src/schemas/plan-limits.ts',
  ])('%s: its sentences use the same name', file => {
    expect(readFileSync(resolve(__dirname, file), 'utf8')).not.toMatch(/talk to ebda store/i);
  });
});
