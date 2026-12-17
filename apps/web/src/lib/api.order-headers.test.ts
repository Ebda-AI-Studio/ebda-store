// @vitest-environment jsdom
/**
 * The guest's view token of an order (SEC-15) is kept when the order is created and goes with EVERY later call for that order, the
 * repeat after a dead session was cleared included: without it the API answers the masked order and no order link.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from './api';

const ORDER = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
type Sent = { url: string; token: string | undefined };
let sent: Sent[] = [];

function serve(order: () => Response, refresh: () => Response) {
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
    sent.push({ url: String(url), token: init?.headers?.['X-Order-View-Token'] });
    if (String(url).endsWith('/public/orders'))
      return answer(201, { success: true, data: { order: { id: ORDER }, viewToken: 'tok-1' } });
    return String(url).includes('/auth/refresh') ? refresh() : order();
  });
}
const to = (id: string) => sent.filter(s => s.url.includes(id)).map(s => s.token);

beforeEach(() => {
  sent = [];
  for (const name of ['localStorage', 'sessionStorage']) {
    const m = new Map<string, string>();
    vi.stubGlobal(name, {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    });
  }
});
afterEach(() => vi.unstubAllGlobals());

const place = () => api.createOrder({} as Parameters<typeof api.createOrder>[0]);

it('the token of the created order goes with its thank-you page, and with no other order', async () => {
  serve(
    () => answer(200, { success: true, data: {} }),
    () => answer(401, {})
  );
  await place();
  await api.getOrder(ORDER);
  await api.getOrder(OTHER);
  expect(to(ORDER)).toEqual(['tok-1']);
  expect(to(OTHER)).toEqual([undefined]);
});

it('a call repeated after a dead session was cleared still carries the token', async () => {
  let first = true;
  serve(
    () => {
      if (!first) return answer(200, { success: true, data: {} });
      first = false;
      return answer(403, { success: false, error: { code: 'CSRF_INVALID', message: 'x' } });
    },
    () => answer(401, { success: false, error: { code: 'NO_SESSION', message: 'x' } })
  );
  await place();
  const r = await api.post(`/payments/instapay/${ORDER}/submit`, {});
  expect(r.success).toBe(true);
  expect(to(ORDER)).toEqual(['tok-1', 'tok-1']);
});
