// @vitest-environment jsdom
/**
 * The platform assistant switches panel, through the REAL api client (lib/api.ts) with only fetch stubbed, so the step-up contract is the real
 * one: the PUT answers 403 STEP_UP_REQUIRED, the shared step-up host is asked ONCE, and only a confirmed prompt retries the PUT.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const confirmMock = vi.hoisted(() => vi.fn(async () => true));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => confirmMock }));
vi.mock('@ebda/ui', () => ({ useToast: () => toast }));
vi.mock('../i18n/useT', () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key,
}));

const stale = {
  success: false,
  error: { code: 'STEP_UP_REQUIRED', message: 'Sign in again to confirm this change' },
};
const flags = {
  global: { mode: 'suggest' },
  product: {},
  killedTools: ['list_orders'],
};
const ok = (data: unknown) => ({ status: 200, body: { success: true, data } });

let calls: Array<{ method: string; url: string; body?: unknown }>;
let queue: Array<{ status: number; body: unknown }>;

async function mount() {
  vi.resetModules();
  const stepUp = await import('../lib/step-up');
  const { AssistantFlagsPanel } = await import('./AssistantFlagsPanel');
  render(<AssistantFlagsPanel />);
  await screen.findByText('assistant.title');
  return stepUp;
}
const puts = () => calls.filter(c => c.method === 'PUT');

beforeEach(() => {
  calls = [];
  queue = [];
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      const next = queue.shift() ?? ok(flags);
      return { ok: next.status < 400, status: next.status, json: async () => next.body };
    })
  );
  confirmMock.mockClear();
  toast.success.mockClear();
  toast.error.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('assistant platform flags panel', () => {
  it('shows the saved flags and the 44px controls', async () => {
    queue.push(ok(flags));
    await mount();
    expect((screen.getByLabelText('assistant.mode') as HTMLSelectElement).value).toBe('suggest');
    expect((screen.getByLabelText('assistant.tools') as HTMLTextAreaElement).value).toBe(
      'list_orders'
    );
    expect(calls[0]).toMatchObject({ method: 'GET' });
    expect(calls[0]!.url).toContain('/api/v1/admin/assistant/flags');
    // tap targets: the select is h-11, every switch row is a 44px label row (foundation tokens, no raw px)
    expect(screen.getByLabelText('assistant.mode').className).toContain('h-11');
    for (const id of ['assistant-stop', 'assistant-product-stop', 'assistant-shadow']) {
      expect(document.querySelector(`label[for="${id}"]`)!.className).toContain('min-h-11');
    }
  });

  it('save: confirms, sends the WHOLE global object, and the step-up prompt is asked once before the retried PUT lands', async () => {
    queue.push(ok(flags));
    const { registerStepUpHost } = await mount();
    let asked = 0;
    registerStepUpHost(settle => {
      asked += 1;
      settle('confirmed');
    });
    queue.push(
      { status: 403, body: stale },
      ok({ global: { kill: true, mode: 'suggest' }, product: {}, killedTools: ['list_orders'] })
    );
    fireEvent.click(screen.getByRole('switch', { name: 'assistant.stop' }));
    fireEvent.click(screen.getByText('assistant.save'));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('assistant.saved'));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(asked).toBe(1);
    expect(puts()).toHaveLength(2); // the refused PUT and the single retry
    expect(puts()[1]!.body).toEqual({
      global: { kill: true, mode: 'suggest' },
      product: { kill: false },
      killedTools: ['list_orders'],
    });
    expect(
      screen.getByRole('switch', { name: 'assistant.stop' }).getAttribute('aria-checked')
    ).toBe('true');
  });

  it('a cancelled step-up saves NOTHING: one PUT, an error is shown, the edit stays in the form', async () => {
    queue.push(ok(flags));
    const { registerStepUpHost } = await mount();
    registerStepUpHost(settle => settle('cancelled'));
    queue.push({ status: 403, body: stale });
    fireEvent.change(screen.getByLabelText('assistant.tools'), {
      target: { value: 'list_orders\nget_analytics' },
    });
    fireEvent.click(screen.getByText('assistant.save'));
    expect((await screen.findByRole('alert')).textContent).toContain('assistant.saveFailed');
    expect(puts()).toHaveLength(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect((screen.getByLabelText('assistant.tools') as HTMLTextAreaElement).value).toBe(
      'list_orders\nget_analytics'
    );
  });

  it('an invalid tool name is refused before any request; declining the confirm sends nothing', async () => {
    queue.push(ok(flags));
    await mount();
    fireEvent.change(screen.getByLabelText('assistant.tools'), { target: { value: 'bad name!' } });
    fireEvent.click(screen.getByText('assistant.save'));
    expect((await screen.findByRole('alert')).textContent).toContain('assistant.invalidTools');
    expect(puts()).toHaveLength(0);
    expect(confirmMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('assistant.tools'), {
      target: { value: 'list_orders' },
    });
    confirmMock.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByText('assistant.save'));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(puts()).toHaveLength(0);
  });
});
