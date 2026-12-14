/// <reference types="@cloudflare/vitest-pool-workers/types" />
import { describe, expect, it, beforeAll } from 'vitest';
import { env } from 'cloudflare:workers';
import { bootstrapMerchant, call, type Merchant } from './merchant-fixture';
import { doSetStoreFields } from './do-read';

// PW1 (PWA-OFF-KILLSWITCH-1): saving the phone-app switch purges the storefront by the store's slug AND its custom domain, not only
// the manifest tag, because the switch decides whether the page links a manifest and that lives in the store record the layout
// resolves plus the edge HTML copy. Proven on the built Worker + StoreDO over HTTP (PUT /stores/:id/pwa/settings). The purge target
// is stubbed at the network edge only: the `gateway-stub` outbound service answers `storefront-stub.test/api/revalidate` and records
// the tags of every purge (vitest.workers.config.mts). Tenant scope: store A's save never purges store B's slug or domain. A purge
// that fails (the storefront answers 500) never fails the save: the save has committed, the cache falls back to its TTL.
const e = env as unknown as {
  PLATFORM_DB: { prepare(q: string): { bind(...a: unknown[]): { run(): Promise<unknown> } } };
  S3_STUB: { fetch(u: string, i?: RequestInit): Promise<Response> };
};
const RUN = crypto.randomUUID().slice(0, 8);
const STUB = 'https://storefront-stub.test';
let A: Merchant;
let B: Merchant;
const domainA = `pwa-a-${RUN}.example.com`;
const domainB = `pwa-b-${RUN}.example.com`;

const purges = async (): Promise<string[][]> => (await e.S3_STUB.fetch(`${STUB}/__purges`)).json();
const mode = (m: string) => e.S3_STUB.fetch(`${STUB}/__mode?m=${m}`, { method: 'POST' });
const save = (m: Merchant, body: unknown) =>
  call(`/stores/${m.storeId}/pwa/settings`, { method: 'PUT', token: m.token, body });
/** The purge is fire-and-forget (waitUntil), so wait for the tag to show up instead of reading once. */
async function waitForTag(tag: string): Promise<string[][]> {
  for (let i = 0; i < 60; i++) {
    const all = await purges();
    if (all.some(t => t.includes(tag))) return all;
    await new Promise(r => setTimeout(r, 100));
  }
  return purges();
}

describe('PWA switch save purges the storefront (workerd + D1)', () => {
  beforeAll(async () => {
    A = await bootstrapMerchant('pwa-purge-a');
    B = await bootstrapMerchant('pwa-purge-b');
    await doSetStoreFields(A.storeId, { domain: domainA });
    await doSetStoreFields(B.storeId, { domain: domainB });
    // the purge reads the slug and the ACTIVE custom domain from the platform store directory
    for (const [m, d] of [
      [A, domainA],
      [B, domainB],
    ] as const)
      await e.PLATFORM_DB.prepare(
        "UPDATE stores SET domain = ?1, domain_status = 'active' WHERE id = ?2"
      )
        .bind(d, m.storeId)
        .run();
    const r = await (e.PLATFORM_DB as any)
      .prepare('SELECT id, slug, domain, domain_status, deleted_at FROM stores WHERE id = ?1')
      .bind(A.storeId)
      .first();
    await mode('ok');
  }, 180_000);

  it('turning the switch off purges the slug host, the slug and the custom domain, plus the manifest tag', async () => {
    const res = await save(A, { pwaEnabled: false });
    expect(res.status, res.text).toBe(200);
    expect(res.json.data.pwaEnabled).toBe(false);
    const all = await waitForTag(`store-domain:${domainA}`);
    const mine = all.find(t => t.includes(`store-domain:${domainA}`));
    expect(mine, JSON.stringify(all)).toBeDefined();
    expect(mine).toEqual(
      expect.arrayContaining([
        `pwa:${A.storeId}`,
        `store-domain:${domainA}`,
        `store-slug:${A.slug}`,
        `store-domain:${A.slug}.ebda.app`,
      ])
    );
  });

  it("store A's save never purges store B (tenant scope)", async () => {
    const before = (await purges()).length;
    const res = await save(A, { pwaEnabled: true });
    expect(res.status, res.text).toBe(200);
    await waitForTag(`pwa:${A.storeId}`);
    const flat = (await purges()).slice(before).flat();
    // every tag this save purged is one of A's own (an allow-list, so a wildcard or another store's tag fails it too)
    const own = new Set([
      `pwa:${A.storeId}`,
      `store-domain:${domainA}`,
      `store-slug:${A.slug}`,
      `store-domain:${A.slug}.ebda.app`,
    ]);
    expect(flat).toContain(`pwa:${A.storeId}`);
    expect(flat.filter(t => !own.has(t))).toEqual([]);
    for (const t of flat) {
      expect(t).not.toContain(B.storeId);
      expect(t).not.toContain(domainB);
      expect(t).not.toContain(B.slug);
    }
  });

  it('a purge that fails does not fail the save: the settings are saved and the answer is 200', async () => {
    await mode('fail');
    try {
      const res = await save(B, { pwaEnabled: false });
      expect(res.status, res.text).toBe(200);
      expect(res.json.success).toBe(true);
      expect(res.json.data.pwaEnabled).toBe(false);
      // the switch really is saved, a read after the failed purge sees it
      const read = await call(`/stores/${B.storeId}/pwa/settings`, { token: B.token });
      expect(read.status, read.text).toBe(200);
      expect(read.json.data.pwaEnabled).toBe(false);
      // and the failing storefront WAS asked (the purge ran, it just did not land)
      expect((await waitForTag(`store-domain:${domainB}`)).flat()).toContain(
        `store-domain:${domainB}`
      );
    } finally {
      await mode('ok');
    }
  });
});
