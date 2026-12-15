/**
 * The store's sitemap is submitted to Search Console once a week per store+host, under the property that covers it,
 * and a failed submit never stops the ingest.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../apps/api/src/lib/logger', () => ({
  default: { warn: vi.fn(), debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const h = vi.hoisted(() => ({ runGscIngest: vi.fn() }));
vi.mock('../../apps/api/src/services/answer-engine/gsc-ingest.service', () => ({
  runGscIngest: h.runGscIngest,
}));
vi.mock('../../apps/api/src/services/feature.service', () => ({
  featureService: { isFeatureEnabled: vi.fn(async () => true) },
}));
vi.mock('../../apps/api/src/lib/jobs/store-db', () => ({
  runInStoreCtx: async (_id: string, fn: () => Promise<unknown>) => fn(),
  withStoreDb: vi.fn(),
  allStoresDirectory: vi.fn(),
}));

import {
  submitStoreSitemap,
  sitemapHost,
  type GscSitemapDeps,
} from '../../apps/api/src/services/answer-engine/gsc-sitemap-submit.service';
import { pickGscTarget } from '../../apps/api/src/services/answer-engine/gsc-client';
import { ingestStoreGsc } from '../../apps/api/src/lib/inngest/functions/gsc-ingest';

/** An in-memory week: the same take/give-back contract the real counter has. */
function deps(host: string | null, sites: string[], over: Partial<GscSitemapDeps> = {}) {
  const taken = new Set<string>();
  return {
    readHost: vi.fn(async () => host),
    resolveTarget: vi.fn(async (hh: string) => pickGscTarget(hh, sites)),
    submit: vi.fn(async () => true),
    takeWeek: vi.fn(async (k: string) => !taken.has(k) && !!taken.add(k)),
    giveWeekBack: vi.fn(async (k: string) => void taken.delete(k)),
    ...over,
  } satisfies GscSitemapDeps;
}

describe('submitStoreSitemap', () => {
  it('custom domain: submits https://<host>/sitemap.xml under the store property, once a week', async () => {
    const d = deps('ameliaaurum.com', ['https://ameliaaurum.com/']);
    expect(await submitStoreSitemap('s1', d)).toBe('submitted');
    expect(d.submit).toHaveBeenCalledTimes(1);
    expect(d.submit).toHaveBeenCalledWith(
      'https://ameliaaurum.com/',
      'https://ameliaaurum.com/sitemap.xml'
    );
    expect(await submitStoreSitemap('s1', d)).toBe('recent');
    expect(d.submit).toHaveBeenCalledTimes(1);
  });

  it('platform store: submits its own sitemap under the parent sc-domain property', async () => {
    const d = deps('shop.ebda.app', ['sc-domain:ebda.app']);
    expect(await submitStoreSitemap('s2', d)).toBe('submitted');
    expect(d.submit).toHaveBeenCalledWith(
      'sc-domain:ebda.app',
      'https://shop.ebda.app/sitemap.xml'
    );
  });

  it('a changed host submits again (the week is keyed by store and host)', async () => {
    const d = deps('old.com', ['sc-domain:old.com', 'sc-domain:new.com']);
    await submitStoreSitemap('s1', d);
    d.readHost.mockResolvedValue('new.com');
    expect(await submitStoreSitemap('s1', d)).toBe('submitted');
    expect(d.submit).toHaveBeenCalledTimes(2);
  });

  it('skips with no property for the host, without taking the week', async () => {
    const d = deps('lonely.com', ['sc-domain:other.com']);
    expect(await submitStoreSitemap('s1', d)).toBe('no_access');
    expect(d.submit).not.toHaveBeenCalled();
    expect(d.takeWeek).not.toHaveBeenCalled();
  });

  it('a rejected or throwing submit never throws, and gives the week back so the next run retries', async () => {
    const d = deps('a.com', ['sc-domain:a.com'], {
      submit: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue(true),
    });
    expect(await submitStoreSitemap('s1', d)).toBe('failed');
    expect(await submitStoreSitemap('s1', d)).toBe('failed');
    expect(d.submit).toHaveBeenCalledTimes(2);
    expect(await submitStoreSitemap('s1', d)).toBe('submitted');
  });

  it('sitemapHost: custom domain without www, else the platform host of the slug', () => {
    expect(sitemapHost({ domain: 'WWW.AmeliaAurum.com', slug: 'amelia' })).toBe('ameliaaurum.com');
    expect(sitemapHost({ domain: null, slug: 'amelia' })).toMatch(/^amelia\./);
    expect(sitemapHost(null)).toBeNull();
  });
});

describe('ingestStoreGsc', () => {
  beforeEach(() => h.runGscIngest.mockReset().mockResolvedValue({ date: '2026-12-14' }));

  it('submits the sitemap during the ingest and still ingests when the submit throws', async () => {
    const sitemapDeps = deps('a.com', ['sc-domain:a.com'], {
      submit: vi.fn(async () => {
        throw new Error('google down');
      }),
    });
    const verifyDeps = {
      listSites: async () => ['sc-domain:a.com'],
      readStore: async () => ({ domain: 'a.com', googleSiteVerification: null }),
    } as never;
    const r = await ingestStoreGsc('s1', { sitemapDeps, verifyDeps });
    expect(sitemapDeps.submit).toHaveBeenCalledTimes(1);
    expect(h.runGscIngest).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ storeId: 's1', skipped: false, date: '2026-12-14' });
  });

  it('ingests even when the sitemap deps themselves blow up before submitting', async () => {
    const sitemapDeps = deps('a.com', [], {
      readHost: vi.fn(async () => {
        throw new Error('db down');
      }),
    });
    const verifyDeps = {
      listSites: async () => ['sc-domain:a.com'],
      readStore: async () => ({ domain: 'a.com', googleSiteVerification: null }),
    } as never;
    expect((await ingestStoreGsc('s1', { sitemapDeps, verifyDeps })).skipped).toBe(false);
  });
});
