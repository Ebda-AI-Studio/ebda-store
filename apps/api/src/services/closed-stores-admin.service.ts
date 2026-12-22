/**
 * Super-admin "Closed stores" view: which stores are closed, who owns them (so the platform owner can contact them) and when the
 * closed-store purge may first wipe each one. Read-only, cross-store by nature, so it reads the platform D1 directory (the same
 * predicate the purge job lists, CLOSED_STORES_WHERE_SQL) and asks the identity SERVICE for the owner's contact; it never
 * touches an identity table. Named columns only: nothing secret can leave through here.
 */
import { d1All } from './platform/billing-d1';
import { getAccountState } from '../lib/identity-client';
import { closedStorePurgePorts } from '../lib/closed-store-purge-adapters';
import { CLOSED_STORES_WHERE_SQL, purgeDueAt } from '../lib/closed-store-purge';

/**
 * Rows per page, nearest their purge first. Each row costs one call to the accounts Worker, and one request may make at most 32
 * Worker invocations (Cloudflare service-binding limit), so the page stays well under that.
 */
export const CLOSED_STORES_PAGE_SIZE = 20;
/** How many closed stores are dated to choose them: the same oldest 500 the purge job works through. */
const DATED = 500;
const OWNER_LOOKUP_CONCURRENCY = 8;

export interface ClosedStoreRow {
  id: string;
  name: string;
  nameAr: string | null;
  slug: string;
  plan: string;
  createdAt: string | null;
  closedAt: string;
  /** null when the owner account is erased or unknown to the identity service */
  owner: { name: string; email: string; phone: string | null } | null;
  ownerLookup: 'ok' | 'gone' | 'unavailable';
  /** Earliest the purge job may wipe it (ISO), null when the fiscal record could not be read. */
  purgeEarliestAt: string | null;
  /** true once that date has passed (the job still waits for its 30-day owner notice). */
  purgeDue: boolean | null;
}

interface Dir {
  id: string;
  name: string;
  name_ar: string | null;
  slug: string;
  plan: string;
  owner_id: string;
  created_at: number | null;
  deleted_at: number;
}

interface ClosedStoresDeps {
  listDirectory(): Promise<Dir[]>;
  owner(userId: string): Promise<{
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
  } | null>;
  fiscalSummary(storeId: string): Promise<{ count: number; lastIssuedAt: number | null }>;
  platformRecordsLastAt(storeId: string): Promise<number | null>;
}

const defaultDeps = (): ClosedStoresDeps => {
  const ports = closedStorePurgePorts();
  return {
    listDirectory: () =>
      d1All<Dir>(
        `SELECT "id", "name", "name_ar", "slug", "plan", "owner_id", "created_at", "deleted_at" FROM "stores" WHERE ${CLOSED_STORES_WHERE_SQL} ORDER BY "deleted_at" LIMIT ${DATED}`
      ),
    owner: userId => getAccountState(userId),
    fiscalSummary: ports.fiscalSummary,
    platformRecordsLastAt: ports.platformRecordsLastAt,
  };
};

const iso = (ms: number | null | undefined) =>
  ms == null ? null : new Date(Number(ms)).toISOString();

async function inChunks<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export async function listClosedStores(
  page = 1,
  now = Date.now(),
  deps: ClosedStoresDeps = defaultDeps()
): Promise<{ stores: ClosedStoreRow[]; total: number; page: number; pageSize: number }> {
  // Date every store first: a fiscal record moves a purge 7 years on, so the closure date alone does not say which is nearest.
  const dated = await inChunks(await deps.listDirectory(), OWNER_LOOKUP_CONCURRENCY, async s => {
    let dueAt: number | null = null;
    try {
      dueAt = purgeDueAt(
        { storeId: s.id, closedAt: Number(s.deleted_at) },
        await deps.fiscalSummary(s.id),
        await deps.platformRecordsLastAt(s.id)
      );
    } catch {
      dueAt = null;
    }
    return { s, dueAt };
  });
  // nearest first; a store whose record could not be read comes before all, so it is never cut
  dated.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
  const from = (page - 1) * CLOSED_STORES_PAGE_SIZE;
  const shown = dated.slice(from, from + CLOSED_STORES_PAGE_SIZE);
  const stores = await inChunks(shown, OWNER_LOOKUP_CONCURRENCY, async ({ s, dueAt }) => {
    let owner: ClosedStoreRow['owner'] = null;
    let ownerLookup: ClosedStoreRow['ownerLookup'] = 'gone';
    try {
      const a = await deps.owner(s.owner_id);
      // an erased account keeps a placeholder address: there is nobody to contact
      if (a && !/@anonymized\.(local|invalid)$/.test(a.email)) {
        owner = {
          name: `${a.firstName} ${a.lastName}`.trim(),
          email: a.email,
          phone: a.phone ?? null,
        };
        ownerLookup = 'ok';
      }
    } catch {
      ownerLookup = 'unavailable';
    }
    return {
      id: s.id,
      name: s.name,
      nameAr: s.name_ar ?? null,
      slug: s.slug,
      plan: s.plan,
      createdAt: iso(s.created_at),
      closedAt: new Date(Number(s.deleted_at)).toISOString(),
      owner,
      ownerLookup,
      purgeEarliestAt: iso(dueAt),
      purgeDue: dueAt == null ? null : dueAt <= now,
    };
  });
  return { stores, total: dated.length, page, pageSize: CLOSED_STORES_PAGE_SIZE };
}
