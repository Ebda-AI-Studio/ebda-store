/** Messaging + customer-value tools (plan 4 E3): campaigns, newsletter, push, WhatsApp consent, pixels, affiliates, loyalty, wallet. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({
  featureEnabled: vi.fn(),
  insertAuditLog: vi.fn(),
  campaign: {
    findCampaignOr404: vi.fn(),
    createCampaignDraft: vi.fn(),
    requestCampaignSend: vi.fn(),
    cancelCampaign: vi.fn(),
    campaignReach: vi.fn(),
  },
  nl: { audience: vi.fn(), broadcast: vi.fn() },
  push: { broadcast: vi.fn(), configured: vi.fn() },
  consent: vi.fn(),
  store: { getById: vi.fn(), updatePixels: vi.fn() },
  aff: { getById: vi.fn(), approve: vi.fn(), createPayout: vi.fn() },
  loy: {
    points: vi.fn(),
    award: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    history: vi.fn(),
    identities: vi.fn(),
  },
  wallet: { balance: vi.fn(), adjust: vi.fn() },
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@api/lib/definer', () => ({ insertAuditLog: m.insertAuditLog }));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn(async () => undefined),
}));
vi.mock('@api/services/feature.service', () => ({
  featureService: { isFeatureEnabled: m.featureEnabled },
}));
vi.mock('@api/lib/store-scoped-read', () => ({
  runInStoreTenantContext: async (_s: string, fn: () => unknown) => fn(),
  readInStoreContext: async (_s: string, fn: () => unknown) => fn(),
}));
vi.mock('@api/lib/repo-factory', () => ({ storeDb: vi.fn() }));
// The refusals (assertCampaignReachable) are the real ones the API uses.
vi.mock('@api/services/campaign.service', async orig => ({
  ...(await orig<typeof import('@api/services/campaign.service')>()),
  ...m.campaign,
}));
const reach = (audience: number, left = audience, sentLast24h = 0) => ({
  audience,
  left,
  sentLast24h,
  dailyCap: 1000,
  remaining: 1000 - sentLast24h,
});
vi.mock('@api/services/newsletter-broadcast.service', () => ({
  BROADCAST_MAX_RECIPIENTS: 400,
  newsletterAudienceSize: m.nl.audience,
  broadcastNewsletter: m.nl.broadcast,
}));
vi.mock('@api/services/push.service', () => ({
  pushService: {
    isConfigured: m.push.configured,
    broadcastToStore: m.push.broadcast,
    listRecentBroadcasts: vi.fn(),
  },
}));
vi.mock('@api/lib/wa/consent', () => ({ WhatsAppConsentService: { record: m.consent } }));
vi.mock('@api/lib/wa/link', () => ({ whatsAppLinkState: vi.fn() }));
vi.mock('@api/services/store.service', () => ({
  StoreService: { getById: m.store.getById, updateMarketingPixels: m.store.updatePixels },
}));
vi.mock('@api/services/affiliate.service', () => ({
  affiliateService: {
    getById: m.aff.getById,
    approve: m.aff.approve,
    reject: vi.fn(),
    suspend: vi.fn(),
    createPayout: m.aff.createPayout,
  },
}));
vi.mock('@api/services/loyalty.service', () => ({
  storeCustomerIdentities: m.loy.identities,
  LoyaltyService: {
    getCustomerPoints: m.loy.points,
    getTransactionHistory: m.loy.history,
    awardBonusPoints: m.loy.award,
    getSettings: m.loy.getSettings,
    updateSettings: m.loy.updateSettings,
  },
}));
vi.mock('@api/services/wallet.service', () => ({
  WALLET_MAX_ENTRY_FILS: 100_000_000,
  WalletService: { getBalance: m.wallet.balance, adminAdjust: m.wallet.adjust },
}));
vi.mock('@api/services/lifecycle-emails.service', () => ({ listLifecycleLog: vi.fn() }));

import { ToolForbidden, effectivePolicy, payloadHash } from '@ebda/shared/smart-layer';
import { storeDb } from '@api/lib/repo-factory';
import { messagingTools } from '@api/smart-layer/tools/messaging.tools';
import { applyOf, ctxOf, previewOf, toolNamed } from './helpers/assistant-tool-harness';
import { applyThenUndo } from './helpers/undo-roundtrip';

const tools = messagingTools();
const T = (n: string) => toolNamed(tools, n);
const cap = { policy: 'confirm', undo: 'unclassified' } as never;

beforeEach(() => {
  vi.clearAllMocks();
  m.featureEnabled.mockResolvedValue(true);
  m.insertAuditLog.mockResolvedValue(undefined);
  m.campaign.campaignReach.mockResolvedValue(reach(120));
  m.campaign.createCampaignDraft.mockResolvedValue({ id: 'cmp-new' });
  m.campaign.requestCampaignSend.mockResolvedValue({ status: 'scheduled', audience: 120 });
  m.nl.audience.mockResolvedValue(50);
  m.push.configured.mockReturnValue(true);
  m.store.getById.mockResolvedValue({
    marketingPixels: { meta: { enabled: false, pixelId: '111111', accessToken: 'EAAB-SECRET' } },
  });
  m.aff.getById.mockResolvedValue({
    id: 'af1',
    name: 'Mona',
    status: 'approved',
    pendingBalance: 25050,
    commissionRate: 10,
    updatedAt: new Date(0),
  });
  m.loy.points.mockResolvedValue({ points: 10 });
  m.loy.history.mockResolvedValue({ transactions: [] });
  m.loy.identities.mockImplementation(
    async (_s: string, ids: string[]) =>
      new Map(
        ids
          .filter(id => id.startsWith('cu'))
          .map(id => [id, { id, firstName: 'Mona', lastName: id, email: 'mona@example.com' }])
      )
  );
  m.loy.award.mockResolvedValue({ newBalance: 110 });
  m.loy.getSettings.mockResolvedValue({
    loyaltyEnabled: false,
    settings: { pointsPerMajorUnit: 1, signupBonus: 100 },
  });
  m.wallet.balance.mockResolvedValue(5000);
  m.wallet.adjust.mockResolvedValue({ entry: { id: 'e1' }, balance: 15000, replayed: false });
});

describe('declarations', () => {
  it('every tool has a capability, no store id argument, and customer-facing writes are confirm', () => {
    for (const t of tools) {
      expect(t.capabilityId).toBeTruthy();
      expect(JSON.stringify(t.jsonSchema)).not.toMatch(/store_?id/i);
    }
    const writes = tools.filter(t => t.policy !== 'free');
    for (const t of writes.filter(t => t.name !== 'pixels_set')) expect(t.policy).toBe('confirm');
    for (const n of [
      'campaign_send',
      'campaign_send_draft',
      'newsletter_broadcast',
      'push_broadcast',
    ])
      expect(T(n).messagesCustomers).toBe(true);
  });
});

describe('campaign_send', () => {
  const a = { subject: 'Eid offer', bodyText: 'Ten percent off\n\nuntil Friday' };
  it('shows the audience size and the exact text; the money/message flags give reasons', async () => {
    const d = await previewOf(T('campaign_send'), a);
    expect(d.rows.find(r => r.label.en === 'Audience size')?.after).toBe(120);
    expect(d.rows.find(r => r.label.en === 'Subject')?.after).toBe('Eid offer');
    expect(d.rows.find(r => r.label.en === 'Message text')?.after).toBe(a.bodyText);
    expect(d.affectedCount).toBe(120);
    expect(effectivePolicy(T('campaign_send'), d, { cap }).reasons).toEqual(
      expect.arrayContaining(['customer_message', 'bulk', 'irreversible'])
    );
    expect(T('campaign_send').inverse).toBeUndefined();
  });
  it('editing one character after the card was issued -> payload hash mismatch', async () => {
    const t = T('campaign_send');
    const a2 = { ...a, bodyText: 'Ten percent off\n\nuntil Friday!' };
    const h1 = await payloadHash(t.name, a, await previewOf(t, a));
    const h2 = await payloadHash(t.name, a2, await previewOf(t, a2));
    expect(h1).not.toBe(h2);
  });
  it('a different audience size also changes the hash (re-preview)', async () => {
    const t = T('campaign_send');
    const h1 = await payloadHash(t.name, a, await previewOf(t, a));
    m.campaign.campaignReach.mockResolvedValue(reach(121));
    expect(await payloadHash(t.name, a, await previewOf(t, a))).not.toBe(h1);
  });
  it('saves a draft with escaped paragraphs then sends it; audited as the assistant', async () => {
    await applyOf(T('campaign_send'), { ...a, bodyText: 'a <b>\n\nsecond' });
    expect(m.campaign.createCampaignDraft.mock.calls[0]![1].bodyHtml).toBe(
      '<p>a &lt;b&gt;</p><p>second</p>'
    );
    expect(m.campaign.requestCampaignSend).toHaveBeenCalledWith('s1', 'cmp-new', undefined);
    expect(m.insertAuditLog.mock.calls[0]![0].details.actor).toBe('assistant');
  });
  it('no card for an empty audience, an over-cap send or half a language; staff cannot apply', async () => {
    m.campaign.campaignReach.mockResolvedValue(reach(0));
    await expect(previewOf(T('campaign_send'), a)).rejects.toThrow(/nobody/);
    m.campaign.campaignReach.mockResolvedValue(reach(2000));
    await expect(previewOf(T('campaign_send'), a)).rejects.toThrow(/only 1000/);
    m.campaign.campaignReach.mockResolvedValue(reach(10));
    await expect(previewOf(T('campaign_send'), { subject: 'x' })).rejects.toThrow();
    await expect(applyOf(T('campaign_send'), a, 'staff')).rejects.toBeInstanceOf(ToolForbidden);
    expect(m.campaign.createCampaignDraft).not.toHaveBeenCalled();
  });
});

describe('campaign_send_draft / campaign_cancel', () => {
  const draft = {
    id: 'c1',
    status: 'draft',
    subject: 'Hi',
    subjectAr: null,
    bodyHtml: '<p>x</p>',
    bodyHtmlAr: null,
    updatedAt: new Date(0),
    recipientCount: 0,
    sentCount: 0,
  };
  it('a hand edit of the draft changes the etag; a sent campaign gets no card', async () => {
    m.campaign.findCampaignOr404.mockResolvedValue(draft);
    const d1 = await previewOf(T('campaign_send_draft'), { campaignId: 'c1' });
    expect(d1.rows.find(r => r.label.en === 'Message text')?.after).toBe('<p>x</p>');
    m.campaign.findCampaignOr404.mockResolvedValue({ ...draft, bodyHtml: '<p>y</p>' });
    expect((await previewOf(T('campaign_send_draft'), { campaignId: 'c1' })).etag).not.toBe(
      d1.etag
    );
    m.campaign.findCampaignOr404.mockResolvedValue({ ...draft, status: 'sent' });
    await expect(previewOf(T('campaign_send_draft'), { campaignId: 'c1' })).rejects.toThrow();
  });
  it('a stopped campaign goes on with the rest: 300 of 800 left, 500 of 1000 sent today', async () => {
    m.campaign.findCampaignOr404.mockResolvedValue(draft);
    m.campaign.campaignReach.mockResolvedValue(reach(800, 300, 500));
    const d = await previewOf(T('campaign_send_draft'), { campaignId: 'c1' });
    expect(m.campaign.campaignReach).toHaveBeenCalledWith('s1', 'c1');
    expect(d.rows.find(r => r.label.en === 'Audience size')?.after).toBe(300);
    expect(d.affectedCount).toBe(300);
    expect(JSON.stringify(d.summary)).not.toContain('800');
    // a space after every full stop, also where the sentence about the rest of the list is put in
    expect(d.summary.ar).toContain('تاني. مينفعش');
    for (const text of [d.summary.ar, d.summary.en]) expect(text).not.toMatch(/\.\S/);
    // one person more than fits
    m.campaign.campaignReach.mockResolvedValue(reach(801, 501, 500));
    await expect(previewOf(T('campaign_send_draft'), { campaignId: 'c1' })).rejects.toThrow(
      /501 people but only 500/
    );
  });
  it('everyone on the list is done: no card, and the campaign list says why in both languages', async () => {
    m.campaign.findCampaignOr404.mockResolvedValue(draft);
    m.campaign.campaignReach.mockImplementation(async (_s: string, id?: string) =>
      id === 'c1' ? reach(80, 0) : reach(80)
    );
    await expect(previewOf(T('campaign_send_draft'), { campaignId: 'c1' })).rejects.toThrow(
      /nobody left/
    );
    const stopped = { status: 'draft', recipientCount: 80, lastError: 'SEND_STALLED' };
    vi.mocked(storeDb).mockResolvedValue({
      campaign: {
        findMany: async () => [
          { ...stopped, id: 'c1' },
          { ...stopped, id: 'c2' },
        ],
      },
    } as never);
    const seen = (await T('campaigns_overview').read!(ctxOf(), {} as never)) as {
      campaigns: { cannotSend?: { ar: string; en: string } }[];
    };
    expect(seen.campaigns[0]!.cannotSend?.en).toMatch(/nobody left/);
    expect(seen.campaigns[0]!.cannotSend?.ar).toMatch(/مفيش حد فاضل/);
    expect(seen.campaigns[1]!.cannotSend).toBeUndefined();
  });
  it('a foreign campaign id throws and never reaches run', async () => {
    m.campaign.findCampaignOr404.mockRejectedValue(new Error('not found'));
    await expect(applyOf(T('campaign_send_draft'), { campaignId: 'x' })).rejects.toThrow();
    await expect(applyOf(T('campaign_cancel'), { campaignId: 'x' })).rejects.toThrow();
    expect(m.campaign.requestCampaignSend).not.toHaveBeenCalled();
    expect(m.campaign.cancelCampaign).not.toHaveBeenCalled();
  });
  it('cancel only a scheduled campaign, irreversibly', async () => {
    m.campaign.findCampaignOr404.mockResolvedValue({ ...draft, status: 'scheduled' });
    await applyOf(T('campaign_cancel'), { campaignId: 'c1' });
    expect(m.campaign.cancelCampaign).toHaveBeenCalledWith('s1', 'c1');
    expect(T('campaign_cancel').undo).toBe('irreversible');
    m.campaign.findCampaignOr404.mockResolvedValue(draft);
    await expect(previewOf(T('campaign_cancel'), { campaignId: 'c1' })).rejects.toThrow();
  });
});

describe('newsletter_broadcast and push_broadcast', () => {
  it('newsletter card carries audience + exact text and refuses over 400', async () => {
    const d = await previewOf(T('newsletter_broadcast'), { subject: 'S', message: 'M' });
    expect(d.affectedCount).toBe(50);
    expect(d.rows.find(r => r.label.en === 'Message text')?.after).toBe('M');
    m.nl.audience.mockResolvedValue(401);
    await expect(
      previewOf(T('newsletter_broadcast'), { subject: 'S', message: 'M' })
    ).rejects.toThrow();
  });
  it('newsletter apply passes the text through the service', async () => {
    m.nl.broadcast.mockResolvedValue({ kind: 'sent', sent: 50, total: 50, errors: [] });
    await applyOf(T('newsletter_broadcast'), { subject: 'S', message: 'M', language: 'ar' });
    expect(m.nl.broadcast).toHaveBeenCalledWith('s1', {
      subject: 'S',
      html: '<p>M</p>',
      text: 'M',
      language: 'ar',
    });
  });
  it('push shows all four texts, refuses an http link and an unset provider', async () => {
    const a = { titleEn: 'T', titleAr: 'ع', bodyEn: 'B', bodyAr: 'ن' };
    const d = await previewOf(T('push_broadcast'), a);
    expect(d.rows.find(r => r.label.en === 'Body (Arabic)')?.after).toBe('ن');
    await expect(previewOf(T('push_broadcast'), { ...a, url: 'http://x.y' })).rejects.toThrow();
    m.push.configured.mockReturnValue(false);
    await expect(previewOf(T('push_broadcast'), a)).rejects.toThrow();
  });
});

describe('whatsapp_consent_revoke', () => {
  it('masks the number on the card and revokes through the consent service', async () => {
    m.consent.mockResolvedValue({ granted: false });
    const d = await previewOf(T('whatsapp_consent_revoke'), { phone: '+201012345678' });
    expect(JSON.stringify(d.rows)).not.toContain('01012345678');
    await applyOf(T('whatsapp_consent_revoke'), { phone: '+201012345678' });
    expect(m.consent).toHaveBeenCalledWith('s1', '+201012345678', {
      consent: false,
      source: 'admin',
    });
  });
});

describe('pixels_set', () => {
  it('previews before/after, never exposes the token, rejects token-looking ids', async () => {
    const d = await previewOf(T('pixels_set'), { platform: 'meta', enabled: true, id: '222222' });
    expect(JSON.stringify(d)).not.toContain('EAAB-SECRET');
    expect(d.rows.find(r => r.label.en === 'Enabled')).toMatchObject({
      before: false,
      after: true,
    });
    await expect(
      previewOf(T('pixels_set'), { platform: 'meta', id: 'EAAB1234567' })
    ).rejects.toThrow();
    await expect(
      previewOf(T('pixels_set'), { platform: 'meta', id: 'a'.repeat(41) })
    ).rejects.toThrow();
  });
  it('apply keeps the stored token and undo restores the before values', async () => {
    const t = T('pixels_set');
    const args = { platform: 'meta', enabled: true, id: '222222' };
    const { draft, applied } = await applyOf(t, args);
    expect(m.store.updatePixels).toHaveBeenCalledWith('s1', {
      meta: { enabled: true, pixelId: '222222', accessToken: 'EAAB-SECRET' },
    });
    expect(t.inverse!(ctxOf(), args as never, draft, applied)).toEqual({
      tool: 'pixels_set',
      args: { platform: 'meta', enabled: false, id: '111111' },
    });
    expect(t.policy).toBe('preview');
  });
});

describe('affiliates', () => {
  it('payout amount comes from state, not args; irreversible with no inverse; money reason', async () => {
    const t = T('affiliate_payout');
    const args = { affiliateId: 'af1', amount: 1 } as never; // a model-typed amount is not an argument (strict schema)
    expect(t.args.safeParse(args).success).toBe(false);
    const d = await previewOf(t, { affiliateId: 'af1' });
    expect(d.rows.find(r => r.label.en === 'Amount (EGP)')?.after).toBe('250.5');
    expect(effectivePolicy(t, d, { cap }).reasons).toEqual(
      expect.arrayContaining(['money', 'irreversible'])
    );
    expect(t.inverse).toBeUndefined();
    await applyOf(t, { affiliateId: 'af1', method: 'instapay' });
    expect(m.aff.createPayout.mock.calls[0]![2]).toMatchObject({
      amount: 25050,
      method: 'instapay',
    });
  });
  it('nothing pending -> no card; a foreign id never pays', async () => {
    m.aff.getById.mockResolvedValueOnce({
      id: 'af1',
      name: 'M',
      status: 'approved',
      pendingBalance: 0,
    });
    await expect(previewOf(T('affiliate_payout'), { affiliateId: 'af1' })).rejects.toThrow();
    m.aff.getById.mockRejectedValue(new Error('not found'));
    await expect(applyOf(T('affiliate_payout'), { affiliateId: 'zz' })).rejects.toThrow();
    expect(m.aff.createPayout).not.toHaveBeenCalled();
  });
  it('approve works only on pending', async () => {
    await expect(
      previewOf(T('affiliate_review'), { affiliateId: 'af1', decision: 'approve' })
    ).rejects.toThrow();
    m.aff.getById.mockResolvedValue({ id: 'af1', name: 'M', status: 'pending', pendingBalance: 0 });
    await applyOf(T('affiliate_review'), { affiliateId: 'af1', decision: 'approve' });
    expect(m.aff.approve).toHaveBeenCalledWith('s1', 'af1', 'u1');
  });
});

describe('loyalty', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `cu${i}`);
  it('loyalty point grant to > 20 customers -> bulk confirm', async () => {
    const t = T('loyalty_award_points');
    const d = await previewOf(t, { customerIds: ids(25), points: 50 });
    expect(d.affectedCount).toBe(25);
    expect(effectivePolicy(t, d, { cap }).reasons).toEqual(
      expect.arrayContaining(['bulk', 'money'])
    );
    const few = await previewOf(t, { customerIds: ids(3), points: 50 });
    expect(effectivePolicy(t, few, { cap }).reasons).not.toContain('bulk');
    expect(t.refs!({ customerIds: ids(2), points: 1 })).toEqual([
      { kind: 'customer', id: 'cu0' },
      { kind: 'customer', id: 'cu1' },
    ]);
  });
  it('awards each customer once through the service; only the owner role', async () => {
    await applyOf(T('loyalty_award_points'), { customerIds: ['cu-a', 'cu-a', 'cu-b'], points: -5 });
    expect(m.loy.award).toHaveBeenCalledTimes(2);
    expect(m.loy.award).toHaveBeenCalledWith(
      's1',
      'cu-a',
      -5,
      'adjust',
      expect.stringMatching(/^Assistant award \[ref [0-9a-f]{12}\]$/)
    );
    await expect(
      applyOf(T('loyalty_award_points'), { customerIds: ['cu-a'], points: 5 }, 'staff')
    ).rejects.toBeInstanceOf(ToolForbidden);
  });
  it('settings: only passed keys change; the tool is irreversible like its capability, so it declares no inverse', async () => {
    const t = T('loyalty_settings_set');
    const args = { signupBonus: 300 };
    const { draft, applied } = await applyOf(t, args);
    expect(m.loy.updateSettings).toHaveBeenCalledWith('s1', { settings: { signupBonus: 300 } });
    expect(t.undo).toBe('irreversible');
    expect(t.inverse).toBeUndefined();
    expect(draft.payload).toMatchObject({ restore: { signupBonus: 100 } }); // the before value is still on the card
    void applied;
    // row 3983: no birthday can be entered anywhere, so the bonus is not offered
    expect(t.args.safeParse({ birthdayBonus: 900 }).success).toBe(false);
    expect(t.description).not.toMatch(/birthday/i);
  });
});

describe('wallet_adjust', () => {
  const args = { customerId: 'cu1', amountEgp: 12.5, note: 'goodwill' };
  it('converts EGP to piasters, shows the before/after balance, money + irreversible', async () => {
    const t = T('wallet_adjust');
    const d = await previewOf(t, args);
    expect(d.rows.find(r => r.label.en === 'Balance (EGP)')).toMatchObject({
      before: '50',
      after: '62.5',
    });
    expect(effectivePolicy(t, d, { cap }).reasons).toEqual(
      expect.arrayContaining(['money', 'irreversible'])
    );
    expect(t.inverse).toBeUndefined();
    await applyOf(t, args);
    expect(m.wallet.adjust.mock.calls[0]![0]).toMatchObject({
      amount: 1250,
      customerId: 'cu1',
      actorId: 'u1',
    });
    expect(t.refs!(args as never)).toEqual([{ kind: 'customer', id: 'cu1' }]);
  });
  it('refuses zero and a debit below the balance', async () => {
    await expect(previewOf(T('wallet_adjust'), { ...args, amountEgp: 0 })).rejects.toThrow();
    await expect(previewOf(T('wallet_adjust'), { ...args, amountEgp: -60 })).rejects.toThrow();
    expect(m.wallet.adjust).not.toHaveBeenCalled();
  });
});

describe('reads', () => {
  it('a read checks the role and the plan feature', async () => {
    const t = T('loyalty_overview');
    await expect(t.read!(ctxOf('staff'), {} as never)).rejects.toThrow();
    m.featureEnabled.mockResolvedValue(false);
    await expect(t.read!(ctxOf(), {} as never)).rejects.toThrow(/feature/);
  });
});

const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

describe('review fix: money cards name the customer', () => {
  const args = { customerId: 'cu1', amountEgp: 12.5, note: 'goodwill' };
  it('wallet_adjust shows the name and a masked e-mail, never the full address', async () => {
    const d = await previewOf(T('wallet_adjust'), args);
    const who = String(d.rows.find(r => r.label.en === 'Customer')?.after);
    expect(who).toContain('Mona cu1');
    expect(who).toContain('m***@example.com');
    expect(JSON.stringify(d)).not.toContain('mona@example.com');
  });
  it('the customer is part of the fingerprint: a renamed customer re-previews', async () => {
    const e1 = (await previewOf(T('wallet_adjust'), args)).etag;
    m.loy.identities.mockImplementation(
      async (_s: string, ids: string[]) =>
        new Map(ids.map(id => [id, { id, firstName: 'Someone', lastName: 'Else', email: 'x@y.z' }]))
    );
    expect((await previewOf(T('wallet_adjust'), args)).etag).not.toBe(e1);
  });
  it('a NAME or fragment given as the id matches nobody: refused, never guessed, nothing moves', async () => {
    const bad = { ...args, customerId: 'Mona' };
    await expect(previewOf(T('wallet_adjust'), bad)).rejects.toThrow(/customer id/);
    await expect(applyOf(T('wallet_adjust'), bad)).rejects.toThrow();
    expect(m.wallet.adjust).not.toHaveBeenCalled();
    await expect(
      previewOf(T('loyalty_award_points'), { customerIds: ['cu1', 'Mona'], points: 5 })
    ).rejects.toThrow(/ask the merchant which one/);
    expect(m.loy.award).not.toHaveBeenCalled();
  });
  it('loyalty_award_points rows name each customer, not a raw id alone', async () => {
    const d = await previewOf(T('loyalty_award_points'), { customerIds: ['cu1'], points: 5 });
    expect(d.rows.some(r => r.label.en.includes('Mona cu1 (m***@example.com)'))).toBe(true);
  });
});

describe('review fix: loyalty_award_points never credits anybody twice', () => {
  it('customer 3 of 5 fails; the retry credits only the ones not yet credited', async () => {
    const ledger = new Map<string, string[]>();
    const credited: string[] = [];
    let failOnce = true;
    m.loy.award.mockImplementation(
      async (_s: string, id: string, _p: number, _t: string, desc: string) => {
        if (id === 'cu3' && failOnce) {
          failOnce = false;
          throw new Error('db down');
        }
        credited.push(id);
        ledger.set(id, [...(ledger.get(id) ?? []), desc]);
        return { newBalance: 1 };
      }
    );
    m.loy.history.mockImplementation(async (_s: string, id: string) => ({
      transactions: (ledger.get(id) ?? []).map(description => ({ description })),
    }));
    const t = T('loyalty_award_points');
    const args = {
      customerIds: ['cu1', 'cu2', 'cu3', 'cu4', 'cu5'],
      points: 10,
      description: 'eid',
    };
    await expect(applyOf(t, args)).rejects.toThrow('db down');
    expect(credited).toEqual(['cu1', 'cu2']);
    const d = await previewOf(t, args); // the engine re-previews after a failed apply
    expect(d.affectedCount).toBe(3);
    await applyOf(t, args);
    expect(credited.sort()).toEqual(['cu1', 'cu2', 'cu3', 'cu4', 'cu5']);
    await expect(previewOf(t, args)).rejects.toThrow(/already credited/);
  });
  it('another request (different points) has another reference and credits again', async () => {
    const ledger = new Map<string, string[]>();
    m.loy.award.mockImplementation(
      async (_s: string, id: string, _p: number, _t: string, desc: string) => {
        ledger.set(id, [...(ledger.get(id) ?? []), desc]);
        return { newBalance: 1 };
      }
    );
    m.loy.history.mockImplementation(async (_s: string, id: string) => ({
      transactions: (ledger.get(id) ?? []).map(description => ({ description })),
    }));
    await applyOf(T('loyalty_award_points'), { customerIds: ['cu1'], points: 10 });
    await applyOf(T('loyalty_award_points'), { customerIds: ['cu1'], points: 20 });
    expect(ledger.get('cu1')).toHaveLength(2);
    expect(new Set(ledger.get('cu1')!.map(d => d.match(/\[ref (\w+)\]/)![1])).size).toBe(2);
  });
});

describe('review fix: campaign schedule and push audience', () => {
  const base = { subject: 'S', bodyText: 'B' };
  it('a past or more-than-30-days schedule is refused at preview; no orphan draft', async () => {
    await expect(previewOf(T('campaign_send'), { ...base, scheduledAt: soon(-1) })).rejects.toThrow(
      /future/
    );
    await expect(previewOf(T('campaign_send'), { ...base, scheduledAt: soon(31) })).rejects.toThrow(
      /30 days/
    );
    await expect(applyOf(T('campaign_send'), { ...base, scheduledAt: soon(31) })).rejects.toThrow();
    expect(m.campaign.createCampaignDraft).not.toHaveBeenCalled();
    const ok = await previewOf(T('campaign_send'), { ...base, scheduledAt: soon(2) });
    expect(ok.affectedCount).toBe(120);
  });
  it('the same window guards sending a saved draft', async () => {
    m.campaign.findCampaignOr404.mockResolvedValue({
      id: 'c1',
      status: 'draft',
      subject: 'S',
      subjectAr: null,
      bodyHtml: '<p>x</p>',
      bodyHtmlAr: null,
      updatedAt: new Date(0),
    });
    await expect(
      previewOf(T('campaign_send_draft'), { campaignId: 'c1', scheduledAt: soon(40) })
    ).rejects.toThrow(/30 days/);
  });
  it('the push card names the audience as the shoppers who allowed notifications on this store', async () => {
    const d = await previewOf(T('push_broadcast'), {
      titleEn: 'T',
      titleAr: 'ع',
      bodyEn: 'B',
      bodyAr: 'ن',
    });
    expect(String(d.rows[0]!.after)).toContain('allowed notifications on this store');
  });
});

// ---- the gate of EVERY tool: staff at preview, staff at apply, plan feature off ---------------------------------------------------------------
const draftRow = {
  id: 'c1',
  status: 'draft',
  subject: 'S',
  subjectAr: null,
  bodyHtml: '<p>x</p>',
  bodyHtmlAr: null,
  updatedAt: new Date(0),
  recipientCount: 0,
  sentCount: 0,
};
const GATED: Array<{ tool: string; args: unknown; feature: boolean; setup?: () => void }> = [
  { tool: 'campaign_send', args: { subject: 'S', bodyText: 'B' }, feature: true },
  {
    tool: 'campaign_send_draft',
    args: { campaignId: 'c1' },
    feature: true,
    setup: () => m.campaign.findCampaignOr404.mockResolvedValue(draftRow),
  },
  {
    tool: 'campaign_cancel',
    args: { campaignId: 'c1' },
    feature: true,
    setup: () =>
      m.campaign.findCampaignOr404.mockResolvedValue({ ...draftRow, status: 'scheduled' }),
  },
  { tool: 'newsletter_broadcast', args: { subject: 'S', message: 'M' }, feature: true },
  {
    tool: 'push_broadcast',
    args: { titleEn: 'T', titleAr: 'ع', bodyEn: 'B', bodyAr: 'ن' },
    feature: true,
  },
  {
    tool: 'whatsapp_consent_revoke',
    args: { phone: '+201012345678' },
    feature: false,
    setup: () => m.consent.mockResolvedValue({ granted: false }),
  },
  { tool: 'pixels_set', args: { platform: 'meta', enabled: true }, feature: true },
  { tool: 'affiliate_review', args: { affiliateId: 'af1', decision: 'suspend' }, feature: true },
  { tool: 'affiliate_payout', args: { affiliateId: 'af1' }, feature: true },
  { tool: 'loyalty_award_points', args: { customerIds: ['cu1'], points: 5 }, feature: true },
  { tool: 'loyalty_settings_set', args: { signupBonus: 5 }, feature: true },
  { tool: 'wallet_adjust', args: { customerId: 'cu1', amountEgp: 5, note: 'n' }, feature: true },
];
describe.each(GATED)('gate of $tool', ({ tool, args, feature, setup }) => {
  beforeEach(() => setup?.());
  it('staff gets no card at preview', async () => {
    await expect(previewOf(T(tool), args, 'staff')).rejects.toThrow(/FORBIDDEN/);
  });
  it('staff cannot apply a card the owner previewed (ToolForbidden)', async () => {
    await expect(applyOf(T(tool), args, 'staff')).rejects.toBeInstanceOf(ToolForbidden);
  });
  it('a super admin is refused too', async () => {
    await expect(previewOf(T(tool), args, 'super_admin')).rejects.toThrow(/FORBIDDEN/);
  });
  if (feature) {
    it('plan feature off: no card, and a card previewed earlier cannot apply', async () => {
      m.featureEnabled.mockResolvedValue(false);
      await expect(previewOf(T(tool), args)).rejects.toThrow(/FORBIDDEN/);
      m.featureEnabled.mockResolvedValue(true);
      const draft = await previewOf(T(tool), args);
      m.featureEnabled.mockResolvedValue(false);
      await expect(T(tool).apply!(ctxOf(), args as never, draft)).rejects.toBeInstanceOf(
        ToolForbidden
      );
    });
  }
});

describe('the free reads keep their screen gates', () => {
  const READS: Array<[string, string[], boolean]> = [
    ['campaigns_overview', ['staff'], true],
    ['newsletter_subscribers_summary', ['staff'], false],
    ['push_recent_broadcasts', ['staff'], true],
    ['whatsapp_link_status', ['staff'], false],
    ['affiliates_overview', ['staff'], true],
    ['loyalty_overview', ['staff'], true],
    ['wallet_overview', ['staff'], true],
  ];
  it.each(READS)(
    '%s refuses staff and, when the screen is plan-gated, a store without the plan',
    async (name, roles, feature) => {
      for (const r of roles) await expect(T(name).read!(ctxOf(r), {} as never)).rejects.toThrow();
      if (feature) {
        m.featureEnabled.mockResolvedValue(false);
        await expect(T(name).read!(ctxOf(), {} as never)).rejects.toThrow(/feature/);
      }
    }
  );
});

describe('undo round trip through the engine', () => {
  it('pixels_set undoes back to the before values, including a pixel that had no id', async () => {
    m.store.getById.mockResolvedValue({ marketingPixels: {} });
    const r = await applyThenUndo(tools, T('pixels_set'), {
      platform: 'tiktok',
      enabled: true,
      id: 'T1234',
    });
    expect(r).toMatchObject({ applied: 'applied', undo: 'undone' });
    expect(m.store.updatePixels).toHaveBeenLastCalledWith(expect.any(String), {
      tiktok: { enabled: false },
    });
  });
  it('every other tool declares itself irreversible with no inverse (nothing to round-trip)', () => {
    for (const t of tools.filter(x => x.policy === 'confirm')) {
      expect(t.undo).toBe('irreversible');
      expect(t.inverse).toBeUndefined();
    }
  });
});
