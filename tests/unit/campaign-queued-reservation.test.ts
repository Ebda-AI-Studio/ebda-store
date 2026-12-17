/**
 * COST-LIMITS-1216: `queuedForSendingCampaigns` is what a newsletter broadcast reserves on top of the mail already sent. The fake store below
 * evaluates the `where` the code sends against real rows, so dropping the `sending` filter, the `queued` filter or the store scope changes the answer.
 */
import { describe, expect, it, vi } from 'vitest';

type Campaign = { id: string; storeId: string; status: string };
type Recipient = { campaignId: string; storeId: string; status: string };

const h = vi.hoisted(() => ({
  campaigns: [] as Array<{ id: string; storeId: string; status: string }>,
  recipients: [] as Array<{ campaignId: string; storeId: string; status: string }>,
}));

vi.mock('@api/lib/repo-factory', () => ({
  storeDb: async () => ({
    campaign: {
      findMany: async ({ where }: { where: { storeId: string; status?: string } }) =>
        h.campaigns.filter(
          (c: Campaign) =>
            c.storeId === where.storeId && (where.status === undefined || c.status === where.status)
        ),
    },
    campaignRecipient: {
      count: async ({
        where,
      }: {
        where: { storeId: string; status?: string; campaignId?: { in: string[] } };
      }) =>
        h.recipients.filter(
          (r: Recipient) =>
            r.storeId === where.storeId &&
            (where.status === undefined || r.status === where.status) &&
            (where.campaignId === undefined || where.campaignId.in.includes(r.campaignId))
        ).length,
    },
  }),
}));

import { queuedForSendingCampaigns } from '@api/services/campaign.service';

const rows = (campaignId: string, storeId: string, status: string, n: number): Recipient[] =>
  Array.from({ length: n }, () => ({ campaignId, storeId, status }));

describe('queuedForSendingCampaigns', () => {
  it('counts only queued recipients of campaigns that are sending, in this store', async () => {
    h.campaigns = [
      { id: 'c1', storeId: 's1', status: 'sending' },
      { id: 'c2', storeId: 's1', status: 'draft' },
      { id: 'c3', storeId: 's1', status: 'sent' },
      { id: 'c4', storeId: 's2', status: 'sending' },
    ];
    h.recipients = [
      ...rows('c1', 's1', 'queued', 5), // counts
      ...rows('c1', 's1', 'sent', 7), // already sent: counted elsewhere, not here
      ...rows('c1', 's1', 'failed', 2),
      ...rows('c2', 's1', 'queued', 11), // a draft holds no reservation
      ...rows('c3', 's1', 'queued', 13), // a finished campaign holds none
      ...rows('c4', 's2', 'queued', 17), // another store
    ];
    expect(await queuedForSendingCampaigns('s1')).toBe(5);
    expect(await queuedForSendingCampaigns('s2')).toBe(17);
  });

  it('no sending campaign means nothing reserved (and no recipient read)', async () => {
    h.campaigns = [{ id: 'c2', storeId: 's1', status: 'draft' }];
    h.recipients = rows('c2', 's1', 'queued', 4);
    expect(await queuedForSendingCampaigns('s1')).toBe(0);
  });
});
