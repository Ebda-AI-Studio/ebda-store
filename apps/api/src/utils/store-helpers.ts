import { Request } from 'express';
import { setResolvedStoreId } from './resolved-store';
import { AppError } from '../middleware/error-handler';
import { AuthPayload } from '../middleware/auth';
import { storeLookupForHost } from '../lib/store-host';
import { lookupStore, resolveStoreId } from '../lib/definer';
import { captureEdgeSnapshot } from '../lib/edge-gens';
import { previewTokenKey } from '../lib/builder-preview-token';
import { redis } from '../services/redis.service';

/**
 * Extracts the authenticated user from the request.
 * Use in routes that run after the `authenticate` middleware —
 * this replaces the `req.user!` non-null assertion with a proper runtime check.
 */
export function getAuthUser(req: Request): AuthPayload {
  if (!req.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Not authenticated');
  }
  return req.user;
}

/**
 * Resolve a store ID from the X-Store-ID / x-store-domain headers, validated
 * against the DB (must be an active store). Returns `undefined` rather than
 * throwing — the shared, non-throwing half that both `getStoreIdFromRequest`
 * (below) and `requireFeature` (middleware/feature-gate.ts) build on.
 *
 * Before this was shared, `requireFeature` had its OWN inline resolution —
 * `req.headers['x-store-id']` read raw, with no DB check and no
 * x-store-domain fallback — on routes with no `:storeId`/`:id` route param
 * (e.g. POST /public/cart/bundles). That let the feature gate and the
 * handler it guards resolve to two DIFFERENT stores for the same request: a
 * client sending only `x-store-domain` (no `x-store-id`) got FEATURE_DISABLED
 * from the gate even when the domain-resolved store had the feature on,
 * because the gate could not see the domain header at all.
 */
const RESOLVED_PUBLIC_STORE = Symbol('ebda.resolvedPublicStore');

export async function resolvePublicStoreId(req: Request): Promise<string | undefined> {
  // Resolved at most once per request: the public-route store scope
  // (`publicStoreContext`) resolves it first and every handler's own
  // `getStoreIdFromRequest` then reuses the answer.
  const memo = (req as unknown as Record<symbol, Promise<string | undefined>>)[
    RESOLVED_PUBLIC_STORE
  ];
  if (memo) return memo;
  const pending = lookupPublicStoreId(req).then(async id => {
    if (id) {
      setResolvedStoreId(req, id);
      // Edge-cache fill (SEO-3): stamp the cache generations before any data read, so a write that lands
      // while this request reads can only make the stored copy invalid, never wrongly valid.
      await captureEdgeSnapshot(req, id);
      return id;
    }
    // CLOSED-SHOP-OWNER-PREVIEW-1: the editor canvas of a shop that has not opened yet. No edge snapshot: a
    // preview read is never stored by any shared cache (setEdgeCache answers `private, no-store` for it).
    const previewId = await lookupOwnerPreviewStoreId(req);
    if (previewId) setResolvedStoreId(req, previewId);
    return previewId;
  });
  (req as unknown as Record<symbol, Promise<string | undefined>>)[RESOLVED_PUBLIC_STORE] = pending;
  return pending;
}

async function lookupPublicStoreId(req: Request): Promise<string | undefined> {
  const headerStoreId = req.headers['x-store-id'] as string | undefined;
  if (headerStoreId) {
    // `stores` is under RLS (R-EBDA-005): an ACTIVE, not-deleted store with this id,
    // through the lookup definer (id only).
    const store = await lookupStore({ id: headerStoreId }, ['active']);
    if (store) return store.id;
  }

  const lookup = storeLookupForHost(req.headers['x-store-domain'] as string | undefined);
  if (lookup) {
    // The host -> store lookup is a SECURITY DEFINER function
    // (`ebda_resolve_store_id`): exact slug / custom-domain match on an active
    // store, id only — the same call the Worker shell makes first.
    const storeId = await resolveStoreId(
      lookup.by === 'slug' ? { slug: lookup.slug } : { domain: lookup.domain }
    );
    if (storeId) return storeId;
  }

  return undefined;
}

/** Header the storefront forwards (server-to-server, set by its middleware only inside the editor iframe). */
export const OWNER_PREVIEW_TOKEN_HEADER = 'x-builder-preview-token';
const OWNER_PREVIEW_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;
/**
 * The catalogue READS the editor canvas makes (home, collection page, product page). Nothing else is opened.
 * Tested against the request PATH only (never the query string) and anchored at BOTH ends with the real mount
 * (`/api/v1` + the `/public` router), so `GET /api/v1/<any-endpoint>?x=/public/products` is not a catalogue read.
 */
const OWNER_PREVIEW_READ_RE =
  /^\/api\/v1\/public\/(?:products(?:\/[^/]+)?|categories(?:\/[^/]+)?|tags)\/?$/;
/** The path of a request, without its query string or fragment. */
function ownerPreviewReadPath(req: Pick<Request, 'originalUrl' | 'url'>): string {
  return (req.originalUrl ?? req.url).split(/[?#]/, 1)[0] ?? '';
}
function isOwnerPreviewRead(req: Pick<Request, 'originalUrl' | 'url'>): boolean {
  return OWNER_PREVIEW_READ_RE.test(ownerPreviewReadPath(req));
}

/**
 * CLOSED-SHOP-OWNER-PREVIEW-1 (Ahmad): while a shop is closed (`status = 'inactive'`), its signed-in owner and staff
 * see the real products and categories in the editor preview; shoppers still see nothing.
 *
 * The credential is the editor canvas token, minted only by `POST /admin/stores/:storeId/builder/pages/:pageKey/
 * preview-token` behind authenticate + store_admin/super_admin + requireStoreAccess, stored in Redis for one hour under
 * `builder-preview:<storeId>:<token>` with the minting user's id. It is honoured here only when ALL hold, else the
 * request resolves exactly as before (no store -> STORE_NOT_RESOLVED):
 *  - a GET/HEAD of a catalogue read (OWNER_PREVIEW_READ_RE): never a cart, an order, a sign-up or any other write;
 *  - the store is INACTIVE (an open store already resolves above; suspended and deleted stores stay refused);
 *  - every tenant selector the request sends (x-store-id, x-store-domain) names that SAME store;
 *  - the Redis entry exists for exactly (that store, that token) and carries the minting user (`userId`):
 *    a token minted for store B never opens store A, an expired or forged token finds no entry.
 * A signed-in session alone (a merchant, a super admin) never opens a closed shop: only the editor's token does.
 */
async function lookupOwnerPreviewStoreId(req: Request): Promise<string | undefined> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return undefined;
  const token = req.headers[OWNER_PREVIEW_TOKEN_HEADER];
  if (typeof token !== 'string' || !OWNER_PREVIEW_TOKEN_RE.test(token)) return undefined;
  if (!isOwnerPreviewRead(req)) return undefined;

  const rawId = req.headers['x-store-id'];
  const headerStoreId = typeof rawId === 'string' && rawId ? rawId : undefined;
  const lookup = storeLookupForHost(req.headers['x-store-domain'] as string | undefined);
  if (!headerStoreId && !lookup) return undefined;
  const byId = headerStoreId ? await lookupStore({ id: headerStoreId }, ['inactive']) : null;
  if (headerStoreId && !byId) return undefined;
  const byHost = lookup
    ? await lookupStore(lookup.by === 'slug' ? { slug: lookup.slug } : { domain: lookup.domain }, [
        'inactive',
      ])
    : null;
  if (lookup && !byHost) return undefined;
  const storeId = (byId ?? byHost)?.id;
  if (!storeId || (byId && byHost && byId.id !== byHost.id)) return undefined;

  const entry = await redis.get<{ pageKey?: unknown; userId?: unknown }>(
    previewTokenKey(storeId, token),
    true
  );
  if (!entry || typeof entry.userId !== 'string' || !entry.userId) return undefined;
  return storeId;
}

export async function getStoreIdFromRequest(req: Request): Promise<string> {
  const storeId = await resolvePublicStoreId(req);
  if (storeId) return storeId;

  throw new AppError(
    400,
    'STORE_NOT_RESOLVED',
    'Unable to resolve store context. Provide X-Store-ID or x-store-domain header.'
  );
}
