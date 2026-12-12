// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A multipart POST (manual refund with a screenshot, receipts, catalog import) that gets 403 STEP_UP_REQUIRED confirms in place
 * through the shared step-up prompt and resends the SAME FormData once. Before this, postMultipart went straight through
 * apiFetch and a stale super admin saw a generic failure with no prompt.
 */
const stale = { status: 403, body: { success: false, error: { code: 'STEP_UP_REQUIRED' } } };
let queue: Array<{ status: number; body: unknown }>;
let sent: unknown[];

beforeEach(() => {
  queue = [];
  sent = [];
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      sent.push(init?.body);
      const n = queue.shift() ?? { status: 200, body: { success: true, data: { ok: true } } };
      const res = {
        ok: n.status < 400,
        status: n.status,
        json: async () => n.body,
        clone: () => res,
      };
      return res;
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

async function load() {
  vi.resetModules();
  const { postMultipart } = await import('./api');
  const { registerStepUpHost } = await import('../../lib/step-up');
  return { postMultipart, registerStepUpHost };
}

describe('postMultipart handles STEP_UP_REQUIRED', () => {
  it('prompts once, then resends the same FormData and returns the data', async () => {
    const { postMultipart, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(settle => {
      opened++;
      settle('confirmed');
    });
    queue = [stale];
    const form = new FormData();
    form.append('file', new Blob(['x']), 'a.png');
    const r = await postMultipart<{ ok: boolean }>(
      '/api/v1/admin/billing/events/e1/manual-refund',
      form
    );
    expect(opened).toBe(1);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(form);
    expect(sent[1]).toBe(form);
    expect(r).toEqual({ data: { ok: true }, error: null });
  });

  it('a cancelled prompt does not resend and reports the refusal', async () => {
    const { postMultipart, registerStepUpHost } = await load();
    registerStepUpHost(settle => settle('cancelled'));
    queue = [stale];
    const r = await postMultipart('/x', new FormData());
    expect(sent).toHaveLength(1);
    expect(r.error).toMatchObject({ code: 'STEP_UP_REQUIRED', status: 403 });
  });

  it('another 403 is left alone (no prompt, no resend)', async () => {
    const { postMultipart, registerStepUpHost } = await load();
    let opened = 0;
    registerStepUpHost(settle => {
      opened++;
      settle('confirmed');
    });
    queue = [{ status: 403, body: { success: false, error: { code: 'FORBIDDEN' } } }];
    const r = await postMultipart('/x', new FormData());
    expect(opened).toBe(0);
    expect(sent).toHaveLength(1);
    expect(r.error).toMatchObject({ code: 'FORBIDDEN' });
  });
});
