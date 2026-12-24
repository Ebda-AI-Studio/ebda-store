import { apiGet, apiPost } from '../../../../../../lib/api';

/**
 * Shapes mirror what apps/api/src/routes/shopify-import.routes.ts returns (services/shopify-import*.service.ts):
 * the API has no runtime response schema, so these are the contract the screen and its tests share.
 */
export interface Preview {
  shopId: string;
  shopName: string;
  host: string;
  currency: string | null;
  currencyBlocksPublish: boolean;
  productCount: number | null;
  samples: Array<{ title: string; image: string | null; price: string | null }>;
  planLimit: { maxProducts: number | null; used: number | null; overCap: boolean };
}

type JobStatus = 'queued' | 'importing' | 'review' | 'done' | 'failed' | 'cancelled';
export const RUNNING_STATUSES: ReadonlySet<string> = new Set(['queued', 'importing']);

interface JobCounts {
  discovered?: number;
  created?: number;
  skipped?: number;
  failed?: number;
  images?: number;
}

export interface JobSummary {
  id: string;
  status: JobStatus;
  sourceHost: string;
  sourceShopName: string | null;
  sourceCurrency: string | null;
  currencyAcknowledged: boolean;
  counts: JobCounts | null;
  errorCode: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface Job extends JobSummary {
  itemCounts: Record<string, number>;
  needsStock: number;
}

type ItemKind = 'product' | 'collection' | 'page' | 'image';
export interface Item {
  id: string;
  kind: ItemKind;
  sourceId: string;
  sourceHandle: string | null;
  title: string | null;
  status: 'pending' | 'created' | 'skipped' | 'failed' | 'undone';
  reasonCode: string | null;
  entityId: string | null;
  flags: string[];
  createdAt: string;
}

export interface PublishResult {
  published: number;
  remaining: number;
  refused: string[];
  noStock: number;
  incomplete: number;
  incompleteCollections: number;
  incompletePages: number;
}

/**
 * How many products an undo deleted, and what it left with the reason (published, in an order, named by a coupon or promotion, edited
 * since). Collections and pages are never deleted: the ones shoppers cannot see come back as HIDDEN.
 */
export interface UndoResult {
  products: number;
  kept: Array<{
    itemId: string;
    kind: string;
    title: string | null;
    reason: 'LIVE' | 'SOLD' | 'NAMED' | 'EDITED' | 'HIDDEN' | 'UNSURE';
  }>;
}

interface Include {
  collections: boolean;
  pages: boolean;
}

/** What an undo removed and can still be restored: at most 100 rows of `total`. */
export interface Removed {
  items: Array<{ itemId: string; title: string | null }>;
  total: number;
}

export interface CallError {
  code: string;
  details?: Record<string, unknown>;
}
export type Result<T> = { data: T; error: null } | { data: null; error: CallError };

const base = (storeId: string) => `/api/v1/stores/${storeId}/shopify-import`;

/** The helpers answer `{data, error}`; a thrown network failure becomes the code NETWORK_ERROR. */
async function call<T>(
  run: () => Promise<{ data: T | null; error: CallError | null }>,
  opts: { emptyOk?: boolean } = {}
): Promise<Result<T>> {
  try {
    const r = await run();
    if (r.error) {
      return { data: null, error: { code: r.error.code || 'GENERIC', details: r.error.details } };
    }
    if ((r.data === null || r.data === undefined) && !opts.emptyOk) {
      return { data: null, error: { code: 'GENERIC' } };
    }
    return { data: r.data as T, error: null };
  } catch {
    return { data: null, error: { code: 'NETWORK_ERROR' } };
  }
}

export const previewShop = (storeId: string, url: string) =>
  call(() => apiPost<Preview>(`${base(storeId)}/preview`, { url }));

export const startImport = (storeId: string, url: string, include: Include) =>
  call(() => apiPost<{ jobId: string }>(base(storeId), { url, ownershipConfirmed: true, include }));

export const listJobs = (storeId: string) =>
  call(() => apiGet<{ jobs: JobSummary[] }>(base(storeId)));

export const getJob = (storeId: string, jobId: string) =>
  call(() => apiGet<Job>(`${base(storeId)}/${jobId}`));

export const cancelJob = (storeId: string, jobId: string) =>
  call(() => apiPost<null>(`${base(storeId)}/${jobId}/cancel`, {}), { emptyOk: true });

export const publishJob = (
  storeId: string,
  jobId: string,
  body: { acknowledgeCurrency?: boolean; acknowledgeStock?: boolean; itemIds?: string[] }
) => call(() => apiPost<PublishResult>(`${base(storeId)}/${jobId}/publish`, body));

export const undoJob = (storeId: string, jobId: string) =>
  call(() => apiPost<UndoResult>(`${base(storeId)}/${jobId}/undo`, {}));

export const listRemoved = (storeId: string, jobId: string) =>
  call(() => apiGet<Removed>(`${base(storeId)}/${jobId}/removed`));

export const restoreRemoved = (storeId: string, jobId: string, itemId: string) =>
  call(() => apiPost<{ restored: boolean }>(`${base(storeId)}/${jobId}/restore`, { itemId }));

interface ItemsPage {
  items: Item[];
  nextCursor: string | null;
}

/** Every item of one kind, page by page (an import is capped at 500 products, so this is a handful of calls). */
export async function listAllItems(
  storeId: string,
  jobId: string,
  kind: ItemKind
): Promise<Result<Item[]>> {
  const out: Item[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 12; page++) {
    const query: string = `kind=${kind}&limit=100${cursor ? `&cursor=${cursor}` : ''}`;
    const r: Result<ItemsPage> = await call(() =>
      apiGet<ItemsPage>(`${base(storeId)}/${jobId}/items?${query}`)
    );
    if (r.error) return r;
    out.push(...r.data.items);
    cursor = r.data.nextCursor;
    if (!cursor) break;
  }
  return { data: out, error: null };
}
