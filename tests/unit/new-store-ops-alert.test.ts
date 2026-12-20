import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCfBindings, setCfBindings } from '@api/cf/bindings';
import { startJob } from '@api/lib/jobs/start';
import { newStoreOpsAlert } from '@api/lib/inngest/functions/new-store-ops-alert';
import { enqueueNewStoreOpsAlert, NEW_STORE_JOINED_EVENT } from '@api/lib/new-store-ops-alert';

const h = vi.hoisted(() => ({
  config: { nodeEnv: 'production', adminUrl: 'https://store.ebda.app' },
  afterCommit: vi.fn().mockResolvedValue(undefined),
  alert: vi.fn().mockResolvedValue('sent'),
}));
vi.mock('@api/config', () => ({ config: h.config }));
vi.mock('@api/lib/inngest/send-after-commit', () => ({ sendEventAfterCommit: h.afterCommit }));
vi.mock('@api/services/alerts.service', () => ({ sendAlert: h.alert }));

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const event = (storeId: string) => ({ name: NEW_STORE_JOINED_EVENT, data: { storeId } });
beforeEach(() => {
  h.config.nodeEnv = 'production';
  vi.stubEnv('DEV_STATS', undefined);
});
afterEach(() => {
  clearCfBindings();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('operator notice for self-serve store creation', () => {
  it('dispatches only after commit with a fixed ID and no merchant contact data', async () => {
    await enqueueNewStoreOpsAlert({ id, slug: 'synthetic-example' });
    expect(h.afterCommit).toHaveBeenCalledExactlyOnceWith(
      'new-store-ops-alert',
      { ...event(id), id: `new-store-ops-alert-${id}` },
      { ifUnhookable: 'drop' }
    );
    expect(h.alert).not.toHaveBeenCalled();
  });

  it('does not dispatch for showroom, production QA convention, development, or dev harness', async () => {
    for (const slug of ['storedemo-souq', 'qa-new-shop'])
      await enqueueNewStoreOpsAlert({ id, slug });
    h.config.nodeEnv = 'development';
    await enqueueNewStoreOpsAlert({ id, slug: 'synthetic-example' });
    h.config.nodeEnv = 'production';
    vi.stubEnv('DEV_STATS', '1');
    await enqueueNewStoreOpsAlert({ id, slug: 'synthetic-example' });
    expect(h.afterCommit).not.toHaveBeenCalled();
  });

  it('starts at most one durable Workflow per store and does not suppress another store', async () => {
    const ids = new Set<string>();
    const create = vi.fn(async ({ id: runId }: { id: string }) => {
      if (ids.has(runId)) throw new Error('instance.already_exists');
      ids.add(runId);
      return { id: runId };
    });
    setCfBindings({ JOBS_WORKFLOW: { create } });
    expect(await startJob(newStoreOpsAlert, { ...event(id), id: 'delivery-a' })).toBe('started');
    expect(await startJob(newStoreOpsAlert, { ...event(id), id: 'delivery-b' })).toBe('duplicate');
    expect(await startJob(newStoreOpsAlert, { ...event(other), id: 'delivery-c' })).toBe('started');
    expect(ids.size).toBe(2);
  });

  it('sends only the admin URL via the existing transport and never retries an ambiguous send', async () => {
    const run = vi.fn((_: string, fn: () => unknown) => fn());
    const context = { step: { run }, runId: 'test', attempt: 0 } as unknown as Omit<
      Parameters<typeof newStoreOpsAlert.handler>[0],
      'event'
    >;
    await newStoreOpsAlert.handler({ ...context, event: event(id) });
    expect(run).toHaveBeenCalledOnce();
    expect(newStoreOpsAlert.options.retries).toBe(0);
    expect(h.alert).toHaveBeenCalledExactlyOnceWith({
      level: 'info',
      scope: 'platform',
      source: 'onboarding.store-created',
      title: 'A new merchant store joined Ebda Store',
      throttleBy: id,
      body: `The merchant created a store. It may not be live yet. View in Store Admin: https://store.ebda.app/stores/${id}`,
    });
  });
});
