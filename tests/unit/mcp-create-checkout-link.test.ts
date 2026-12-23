/**
 * AGENT-CHECKOUT-LINK-1: the keyless `create_checkout_link` tool. Needs no store key, builds the link on the store's own host
 * (slug host or custom domain), refuses unsold items, and is rate limited. It places nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mint = vi.hoisted(() => vi.fn());
const quota = vi.hoisted(() => vi.fn());
vi.mock('@api/lib/agent-checkout/link', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  mintAgentCheckoutLink: mint,
  takeAgentLinkQuota: quota,
}));
vi.mock('@api/middleware/security', async () => ({
  ...(await import('../../apps/api/src/middleware/__tests__/open-limiters')).openLimiters,
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@api/lib/logger', () => ({
  default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { buildStoreMcpServer } from '@api/mcp/store-mcp-server';
import { AGENT_CREDENTIAL_REQUIRED_MESSAGE } from '@api/mcp/agent-auth';
import { mcpSdk } from '../helpers/mcp-sdk';

type Handler = (args: unknown, extra: unknown) => Promise<{ content: { text: string }[] }>;
const tool = (store: object): Handler =>
  (
    buildStoreMcpServer(mcpSdk, store as never) as unknown as {
      _registeredTools: Record<string, { handler: Handler }>;
    }
  )._registeredTools.create_checkout_link!.handler;
const anonymous = {
  authInfo: { token: '', clientId: 'anonymous', scopes: [], extra: { ip: '9.9.9.9' } },
};
const items = [{ productId: 'p1', quantity: 2 }];
const slugStore = { id: 's1', name: 'A', slug: 'shop-a', currency: 'EGP', domain: null };
const customStore = { ...slugStore, domain: 'shop.example.com' };

beforeEach(() => {
  mint.mockReset();
  quota.mockReset().mockResolvedValue(undefined);
  mint.mockResolvedValue({
    ok: true,
    token: 'T.S',
    preview: [{ productId: 'p1', title: 'W', quantity: 2, inStock: true }],
  });
});

describe('create_checkout_link', () => {
  it('works with no key and links to the slug host', async () => {
    const out = JSON.parse((await tool(slugStore)({ items }, anonymous)).content[0]!.text);
    expect(out.checkoutUrl).toMatch(/^https:\/\/shop-a\.[^/]+\/cart\/from-wa\?t=T\.S$/);
    expect(out).not.toHaveProperty('subtotal');
    expect(mint).toHaveBeenCalledWith('s1', items);
    expect(quota).toHaveBeenCalledWith('s1', '9.9.9.9');
  });

  it('links to the custom domain when the store has one', async () => {
    const out = JSON.parse((await tool(customStore)({ items }, anonymous)).content[0]!.text);
    expect(out.checkoutUrl).toBe('https://shop.example.com/cart/from-wa?t=T.S');
  });

  it('refuses items the store does not sell, naming them', async () => {
    mint.mockResolvedValue({ ok: false, bad: [{ productId: 'p9', reason: 'not_sold_here' }] });
    await expect(tool(slugStore)({ items }, anonymous)).rejects.toMatchObject({
      code: 'ITEM_NOT_AVAILABLE',
      message: expect.stringContaining('Product p9 is not sold by this store'),
    });
  });

  it('says which item needs a variant, and which variants it has', async () => {
    mint.mockResolvedValue({
      ok: false,
      bad: [
        {
          productId: 'p1',
          reason: 'needs_variant',
          title: 'Ring',
          variants: [{ id: 'v1', title: 'Large' }],
        },
      ],
    });
    await expect(tool(slugStore)({ items }, anonymous)).rejects.toMatchObject({
      message: expect.stringContaining(
        'Product p1 (Ring) needs a variantId. Choose one: Large = v1.'
      ),
    });
  });

  it('a keyless add_to_cart is told about the link', () => {
    expect(AGENT_CREDENTIAL_REQUIRED_MESSAGE).toContain('call create_checkout_link');
  });

  it('stops at the rate limit before touching the store', async () => {
    quota.mockRejectedValue(Object.assign(new Error('x'), { code: 'RATE_LIMITED' }));
    await expect(tool(slugStore)({ items }, anonymous)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
    expect(mint).not.toHaveBeenCalled();
  });
});
