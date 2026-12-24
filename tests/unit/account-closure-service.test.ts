import { describe, it, expect, vi } from 'vitest';
// LEGAL-STOP-1223: these assert the dated words, which come back when the hold is lifted.
vi.mock('@api/config/store-deletion-hold', () => ({ storeDeletionHeld: () => false }));
vi.mock('@ebda/database', () => ({ withStore: vi.fn() }));
vi.mock('@api/lib/definer', () => ({ ownedStoreIds: vi.fn() }));

import { closeNonCustomerAccount, type ClosureDeps } from '@api/services/account-closure.service';
import type { OwnedStore } from '@api/services/account-closure-stores';

const NOW = Date.parse('2027-01-10T09:00:00.000Z');
const request = (over: Record<string, unknown> = {}) =>
  ({
    id: 'd1',
    requestedBy: 'u',
    requestedAt: '2027-01-05T09:00:00.000Z',
    executeAfter: '2027-01-19T09:00:00.000Z',
    state: 'pending',
    ...over,
  }) as OwnedStore['deletionRequest'];

type Over = Partial<ClosureDeps> & {
  flag?: string;
  owned?: string[];
  billed?: string[];
  requests?: Record<string, OwnedStore['deletionRequest']>;
  /** The stores we suspended. */
  held?: string[];
  status?: string;
};
function deps(over: Over = {}) {
  const run = vi.fn(async (_e: unknown, _s: unknown, subject: { requestId: string }) => ({
    requestId: subject.requestId,
    kind: 'merchant',
    subjectHash: 'h',
    startedAt: '',
    status: over.status ?? 'done',
    surfaces: [],
    errors: [],
  }));
  const recordRequest = vi.fn(async () => undefined);
  const d: ClosureDeps = {
    env: { PDPL_CF_ERASURE_ENABLED: over.flag ?? 'true' },
    ownedStoreIds: async () => over.owned ?? [],
    describeStores: async ids =>
      ids.map(id => ({
        id,
        name: `Shop ${id}`,
        heldByPlatform: over.held?.includes(id) ?? false,
        deletionRequest: over.requests?.[id] ?? null,
      })),
    liveBilledStoresOf: async () => over.billed ?? [],
    loginSurfaces: () => [{ name: 'login' } as never],
    claimClosing: async () => true,
    recordRequest,
    run: run as never,
    now: () => NOW,
    ...(over.describeStores ? { describeStores: over.describeStores } : {}),
    ...(over.alert ? { alert: over.alert } : {}),
  };
  return { d, run, recordRequest };
}
const close = (d: ClosureDeps) => closeNonCustomerAccount({ userId: 'u', requestId: 'r' }, d);
type Refusal = {
  statusCode: number;
  code: string;
  details: { messageEn: string; messageAr: string; stores: Array<Record<string, unknown>> };
};
const refusal = async (d: ClosureDeps) =>
  (await close(d).then(
    () => {
      throw new Error('the account was closed');
    },
    e => e
  )) as Refusal;

describe('closeNonCustomerAccount (M-024)', () => {
  it('S3 flag off: records the request, alerts ops, erases nothing, and does NOT claim success (503)', async () => {
    const alert = vi.fn(async () => undefined);
    const { d, run, recordRequest } = deps({ flag: 'false', owned: ['s1'], alert });
    await expect(close(d)).rejects.toMatchObject({ statusCode: 503, code: 'ERASURE_NOT_ENABLED' });
    expect(recordRequest).toHaveBeenCalledWith('u', 'r', ['s1']);
    expect(alert).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
  });

  it('S3 flag off: the message is honest in Arabic and English', async () => {
    const { d } = deps({ flag: 'false' });
    const err = await close(d).catch(e => e);
    expect(err.message).toMatch(/لسه موجودين/);
    expect(err.message).toMatch(/your account and data still exist/i);
  });

  it('a user with no store left (staff, or an owner whose stores are deleted) closes: the login only', async () => {
    const { d, run } = deps();
    expect((await close(d)).status).toBe('erased');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1]).toEqual([{ name: 'login' }]);
    expect(run.mock.calls[0][2]).toMatchObject({ requestId: 'r', storeId: '', ownerUserId: 'u' });
  });

  it('a login erasure that did not finish is 503, never a success', async () => {
    const { d } = deps({ status: 'failed' });
    await expect(close(d)).rejects.toMatchObject({ statusCode: 503, code: 'CLOSURE_INCOMPLETE' });
  });
});

describe('ACCOUNT-CLOSE-2: closing an account never erases a store', () => {
  it('an owner of open stores without a billed plan is refused, every store is named, nothing runs', async () => {
    const { d, run, recordRequest } = deps({ owned: ['s1', 's2'] });
    const e = await refusal(d);
    expect(e).toMatchObject({ statusCode: 409, code: 'OWNER_STILL_OWNS_STORES' });
    for (const text of [e.details.messageEn, e.details.messageAr]) {
      expect(text).toContain('Shop s1');
      expect(text).toContain('Shop s2');
      expect(text).toContain('14');
    }
    expect(run).not.toHaveBeenCalled();
    expect(recordRequest).not.toHaveBeenCalled();
  });

  it('the way on is spelled out in both languages: delete the store, the oldest last, then the account', async () => {
    const { d } = deps({ owned: ['s1', 's2'] });
    const { messageEn, messageAr } = (await refusal(d)).details;
    expect(messageEn).toMatch(
      /Settings.*"Delete this store".*oldest store last.*close your account/
    );
    expect(messageAr).toMatch(/إعداداته.*«امسح المتجر ده».*أقدم متجر عندك في الآخر.*اقفل حسابك/);
    expect(messageAr).not.toMatch(/[٠-٩]/);
  });

  it('a billed store keeps its own code and says to cancel the subscription first', async () => {
    const { d, run } = deps({ owned: ['s1'], billed: ['s1'] });
    const e = await refusal(d);
    expect(e).toMatchObject({ statusCode: 409, code: 'OWNER_HAS_LIVE_BILLED_STORE' });
    expect(e.details.messageEn).toMatch(/running subscription.*Billing page/);
    expect(e.details.messageAr).toMatch(/صفحة الفوترة/);
    expect(run).not.toHaveBeenCalled();
  });

  it('a store in its 14-day wait still blocks, with its date in both languages', async () => {
    const { d } = deps({ owned: ['s1'], requests: { s1: request() } });
    const { messageEn, messageAr, stores } = (await refusal(d)).details;
    expect(messageEn).toContain('"Shop s1" will be deleted on 2027-01-19.');
    expect(messageAr).toContain('«Shop s1» هيتمسح يوم 2027-01-19.');
    expect(stores[0]).toMatchObject({ standing: 'scheduled', deletedOn: '2027-01-19' });
  });

  it.each([
    [
      'a blocked deletion',
      { lastBlock: { code: 'STORE_HAS_MONEY_IN_FLIGHT', at: 'x' } },
      /is on hold/,
    ],
    ['a date that has passed', { executeAfter: '2027-01-09T09:00:00.000Z' }, /has not finished/],
    ['an unreadable date', { executeAfter: 'soon' }, /has not finished/],
  ])('%s is never shown as a date to wait for', async (_n, over, line) => {
    const { d } = deps({ owned: ['s1'], requests: { s1: request(over) } });
    const { messageEn, stores } = (await refusal(d)).details;
    expect(messageEn).toMatch(line);
    expect(messageEn).not.toMatch(/will be deleted on/);
    expect(stores[0]).not.toHaveProperty('deletedOn');
  });

  it('one free shop is enough to refuse: the login is not touched, and nothing says "oldest store last"', async () => {
    const { d, run } = deps({ owned: ['s1'] });
    const e = await refusal(d);
    expect(e).toMatchObject({ statusCode: 409, code: 'OWNER_STILL_OWNS_STORES' });
    expect(e.details.messageEn).toContain('"Shop s1" is still open');
    expect(e.details.messageEn).not.toContain('oldest store last');
    expect(run).not.toHaveBeenCalled();
  });

  it('a normal store beside one we suspended: delete the first, contact us about the second', async () => {
    const { d, run } = deps({ owned: ['s1', 's2'], held: ['s2'] });
    const { messageEn, messageAr, stores } = (await refusal(d)).details;
    expect(stores.map(s => s.standing)).toEqual(['open', 'suspended']);
    expect(messageEn).toContain('"Shop s1" is still open');
    expect(messageEn).toMatch(/"Shop s2" was suspended by Ebda Store\..*approve.*ahlan@ebda\.app/);
    expect(messageAr).toMatch(/«Shop s2» موقوف من ابدأ ستور\..*يوافق.*ahlan@ebda\.app/);
    expect(run).not.toHaveBeenCalled();
  });

  it('a store we suspended is never told to press Delete or to cancel a subscription, and shows no date', async () => {
    const { d } = deps({ owned: ['s1'], held: ['s1'], billed: ['s1'] });
    const { messageEn, stores } = (await refusal(d)).details;
    expect(stores[0].standing).toBe('suspended');
    expect(messageEn).not.toMatch(/Delete this store|Billing page/);
    const asked = deps({ owned: ['s1'], held: ['s1'], requests: { s1: request() } });
    const waiting = (await refusal(asked.d)).details;
    expect(waiting.stores[0].standing).toBe('awaiting');
    expect(waiting.messageEn).toContain('is waiting for our team to approve it');
    expect(waiting.messageEn).not.toContain('will be deleted on');
  });

  it('a cancelled deletion is an open store again, and a running one says so', async () => {
    const { d } = deps({
      owned: ['s1', 's2'],
      requests: { s1: request({ state: 'cancelled' }), s2: request({ state: 'executing' }) },
    });
    expect((await refusal(d)).details.stores.map(s => s.standing)).toEqual(['open', 'running']);
  });

  it('a store whose record is missing sends the owner to support', async () => {
    const { d } = deps({
      owned: ['s1'],
      describeStores: async () => [
        { id: 's1', name: null, heldByPlatform: false, deletionRequest: null },
      ],
    });
    expect((await refusal(d)).details.messageEn).toMatch(/contact Ebda Store support/);
  });

  it('a store that cannot be read refuses the closure: nothing is erased', async () => {
    const { d, run } = deps({
      owned: ['s1'],
      describeStores: async () => {
        throw new Error('store unreachable');
      },
    });
    await expect(close(d)).rejects.toThrow('store unreachable');
    expect(run).not.toHaveBeenCalled();
  });
});
