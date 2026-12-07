import { vi } from 'vitest';
import type { Item, Job, Preview, PublishResult } from './api';

/**
 * The network edge for the import screen's tests: `fetch` is replaced, the real `apiRequest` runs on top of it, and each route
 * answers with the API's own envelope (`{ success, data }` or `{ success: false, error: { code, message, details } }`).
 */
export type Handler = (req: { method: string; path: string; body: unknown }) => {
  status?: number;
  data?: unknown;
  error?: { code: string; message?: string; details?: Record<string, unknown> };
} | null;

interface EdgeCall {
  method: string;
  path: string;
  body: unknown;
}

// pq-allow(unused-export): imported by both screen tests
export function installEdge(handlers: Handler[]) {
  const calls: EdgeCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const path = url.pathname + url.search;
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    for (const h of handlers) {
      const out = h({ method, path, body });
      if (!out) continue;
      if (out.error) {
        return new Response(
          JSON.stringify({
            success: false,
            error: { message: 'x', ...out.error },
          }),
          { status: out.status ?? 400, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true, data: out.data }), {
        status: out.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ success: false, error: { code: 'NOT_FOUND', message: 'no route' } }),
      { status: 404, headers: { 'content-type': 'application/json' } }
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  return { calls, fetchMock };
}

// pq-allow(unused-export): imported by ShopifyImportPanel.test.tsx
export const previewFixture = (over: Partial<Preview> = {}): Preview => ({
  shopId: '1001',
  shopName: 'Sample Shop',
  host: 'sample.example',
  currency: 'EGP',
  currencyBlocksPublish: false,
  productCount: 42,
  samples: [
    { title: 'Linen shirt', image: null, price: '450.00' },
    { title: 'Canvas bag', image: null, price: '300.00' },
  ],
  planLimit: { maxProducts: 500, used: 3, overCap: false },
  ...over,
});

// pq-allow(unused-export): imported by both screen tests (multi-line imports the guard does not read)
export const jobFixture = (over: Partial<Job> = {}): Job => ({
  id: 'j1',
  status: 'review',
  sourceHost: 'sample.example',
  sourceShopName: 'Sample Shop',
  sourceCurrency: 'EGP',
  currencyAcknowledged: false,
  counts: { discovered: 5, created: 3, skipped: 1, failed: 1, images: 6 },
  errorCode: null,
  startedAt: '2026-12-07T10:00:00.000Z',
  completedAt: '2026-12-07T10:02:00.000Z',
  createdAt: '2026-12-07T09:59:00.000Z',
  itemCounts: { created: 3, skipped: 1, failed: 1 },
  needsStock: 3,
  ...over,
});

let n = 0;
// pq-allow(unused-export): imported by [jobId]/page.test.tsx (a multi-line import the guard does not read)
export const itemFixture = (over: Partial<Item> = {}): Item => {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    kind: 'product',
    sourceId: `src-${n}`,
    sourceHandle: `handle-${n}`,
    title: `Product ${n}`,
    status: 'created',
    reasonCode: null,
    entityId: `ent-${n}`,
    flags: [],
    createdAt: '2026-12-07T10:00:00.000Z',
    ...over,
  };
};

// pq-allow(unused-export): imported by [jobId]/page.test.tsx (a multi-line import the guard does not read)
export const publishFixture = (over: Partial<PublishResult> = {}): PublishResult => ({
  published: 3,
  remaining: 0,
  refused: [],
  noStock: 0,
  incomplete: 0,
  incompleteCollections: 0,
  incompletePages: 0,
  ...over,
});
