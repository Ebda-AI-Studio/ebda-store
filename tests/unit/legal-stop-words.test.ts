// @repo-wide-guard
/**
 * LEGAL-STOP-1223: while shop deletion is on hold, no mail or screen gives a deletion date, and every refusal says so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STORE_DELETION_HOLD_NOTE, storeDeletionHeld } from '@ebda/shared';

const h = vi.hoisted(() => ({ mail: vi.fn(async (_m: unknown) => undefined) }));
vi.mock('@api/services/email.service', () => ({ EmailService: { sendPlatformRaw: h.mail } }));
vi.mock('@api/services/store.service', () => ({ StoreService: {} }));
vi.mock('@api/lib/inngest/client', () => ({ inngest: { send: vi.fn() } }));
vi.mock('@api/lib/repo-factory', () => ({ storeWritesToDo: async () => false }));
vi.mock('@api/lib/store-create-do', () => ({ ownerStores: vi.fn() }));
vi.mock('@api/lib/identity-client', () => ({ getAccountState: vi.fn() }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(),
}));
vi.mock('@api/services/billing/billing-parent', () => ({ sortOwnerStores: (x: unknown) => x }));
vi.mock('@api/services/account-closure-guard', () => ({ BILLED_SUBSCRIPTION_STATUSES: [] }));
vi.mock('@api/services/store-closure.service', () => ({ moneyInFlight: vi.fn() }));
vi.mock('@api/cf/bindings', () => ({ cfBindings: () => undefined }));
vi.mock('@ebda/database', () => ({ withStore: vi.fn(), withUser: vi.fn() }));

import { ownerStillOwnsStores } from '@api/services/account-closure-stores';

const DATE = /2027-01-19|14 days|14 يوم|will be deleted|هيتحذف|هيتمسح يوم/;
const request = {
  id: 'r1',
  requestedBy: 'u1',
  requestedAt: '2027-01-05T09:00:00.000Z',
  executeAfter: '2027-01-19T09:00:00.000Z',
  state: 'pending' as const,
};

beforeEach(() => h.mail.mockClear());

describe('while the hold is on', () => {
  it('the hold is on', () => expect(storeDeletionHeld()).toBe(true));

  it.each(['en', 'ar'] as const)('the admin refusal says the same %s sentence as the API', lang => {
    const messages = JSON.parse(
      fs.readFileSync(
        path.join(__dirname, `../../apps/admin/src/i18n/messages/${lang}.json`),
        'utf8'
      )
    ) as { storeLifecycle: { heldRefusal: string } };
    expect(messages.storeLifecycle.heldRefusal).toBe(STORE_DELETION_HOLD_NOTE[lang]);
  });

  it('the mail after a request records it and gives no date', async () => {
    const { productionDeletionDeps } = await import('@api/services/store-deletion.wiring');
    await productionDeletionDeps().notifyOwner('scheduled', {
      to: 'owner@example.com',
      storeName: 'Shop',
      slug: 'shop',
      executeAfter: request.executeAfter,
    });
    const sent = h.mail.mock.calls[0][0] as { subject: string; text: string; html: string };
    expect(`${sent.subject} ${sent.text} ${sent.html}`).not.toMatch(DATE);
    expect(sent.text).toContain('is recorded');
    expect(sent.text).toContain('nothing has been deleted');
    expect(sent.text).toContain('مفيش حاجة اتمسحت');
  });

  it.each([
    ['waiting', request],
    ['past its date', { ...request, executeAfter: '2020-01-01T00:00:00.000Z' }],
  ])('the account closure refusal gives no date for a request %s', (_n, deletionRequest) => {
    const e = ownerStillOwnsStores(
      [{ id: 's1', name: 'Shop', heldByPlatform: false, deletionRequest }],
      [],
      Date.parse('2027-01-10T00:00:00.000Z')
    ) as unknown as { details: { messageEn: string; messageAr: string; stores: object[] } };
    const { messageEn, messageAr, stores } = e.details;
    expect(`${messageEn} ${messageAr}`).not.toMatch(DATE);
    expect(messageEn).toContain(STORE_DELETION_HOLD_NOTE.en);
    expect(messageAr).toContain(STORE_DELETION_HOLD_NOTE.ar);
    expect(stores[0]).not.toHaveProperty('deletedOn');
  });

  // Help pages are static text: this fails when the hold is lifted and a note is left behind, and the other way round.
  it.each(['en', 'ar'])('the %s help pages say so as long as the hold is on', lang => {
    const note = lang === 'en' ? 'Shop deletion is on hold for now' : 'مسح المتاجر متوقف دلوقتي';
    for (const page of ['delete-your-store', 'download-your-data-or-close-account']) {
      const text = fs.readFileSync(
        path.join(__dirname, '../../apps/help/content', lang, `${page}.mdx`),
        'utf8'
      );
      expect(text.includes(note)).toBe(storeDeletionHeld());
    }
  });
});
