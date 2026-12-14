# Closed shop: the owner sees the real catalogue in the editor preview

Decision: CLOSED-SHOP-OWNER-PREVIEW-1 (Ahmad, DECISIONS.md). Register: "CLOSED SHOP: THE EDITOR PREVIEW SHOWS NO
PRODUCTS AND NO CATEGORIES" (first client shop finding 26). While a shop is closed, its signed-in owner and staff see the
real products and categories in the editor preview. Shoppers still see nothing.

## Four lines

- **What must work:** the editor canvas of a closed shop (`stores.status = 'inactive'`, every new shop until it opens)
  shows its active products and categories on the home page, the collection page and the product page.
- **Flows exercised:** owner mints the canvas token, then the canvas SSR reads `/public/products`, `/public/categories`
  and `/public/tags`. A shopper, another merchant, a forged, expired or other-store token, and writes are all checked.
- **What must NOT change:** an open shop resolves and caches exactly as before. A closed or suspended shop stays
  invisible to everyone without the owner's token. CORS is unchanged. No write path opens.
- **Done:** a workerd test (built Worker + D1 + StoreDO) shows the owner gets the catalogue and everyone else is refused.
  It was red on old code (`400 STORE_NOT_RESOLVED`). Mutation checks turn each guard red.

## How the preview fetches today

1. The admin editor (`apps/admin/.../builder/_components/Canvas.tsx`) mints a token through
   `POST /admin/stores/:storeId/builder/pages/:pageKey/preview-token`. That route sits behind `authenticate`,
   `authorize('store_admin','super_admin')` and `requireStoreAccess`. The token is 192 random bits, stored in Redis as
   `builder-preview:<storeId>:<token>` with a TTL of 3600 s.
2. The editor loads the storefront in an iframe: `https://<host>/?_preview=…&_builder=<token>`. Only inside `?_preview`
   does the storefront middleware (`apps/web/middleware.ts`) forward `_builder` as `x-builder-preview-token`, after
   stripping any client-sent copy.
3. The SSR resolves the store with `GET /public/store/resolve` plus the token. That route already accepts an inactive
   store when the token is bound to it (`resolveBuilderPreviewStoreId`), so the canvas renders.
4. The catalogue reads (`/public/products…`, `/public/categories`, `/public/tags`) are server-to-server and send
   `X-Store-ID` + `x-store-domain` with no token. They resolve the store in the ONE public resolver
   (`resolvePublicStoreId`, `apps/api/src/utils/store-helpers.ts`), which accepts ACTIVE stores only. The result is
   `400 STORE_NOT_RESOLVED`, the fetch returns null, and `StarterSlot` shows «Your products will show here».

## Where the refusal happens

- **Store resolver (the cause):** `lookupPublicStoreId` matches active stores only.
- **CORS:** the `403 CORS_ORIGIN_NOT_ALLOWED` in the finding is the browser-origin check (custom-domain origins are looked
  up among active stores). The canvas catalogue is rendered server-side, so CORS is not in its path. It stays unchanged,
  because widening it would expose the closed shop to browsers.
- **Public edge cache** (`apps/api/src/cf/public-edge-cache.ts`): it already bypasses any request that carries
  `x-builder-preview-token`.

## The change (least privilege)

1. **Resolver** (`utils/store-helpers.ts`, `lookupOwnerPreviewStoreId`). This runs only after the unchanged active lookup
   misses, and it resolves only when ALL of these hold:
   - the method is GET/HEAD and the path is a catalogue read: `/public/products`, `/public/products/:slug`,
     `/public/categories`, `/public/categories/:slug`, `/public/tags`. Never cart, orders, sign-up or reviews.
   - the store is `inactive`. Suspended and deleted shops stay refused.
   - every tenant selector sent (`x-store-id`, `x-store-domain`) names that same store.
   - the Redis entry for exactly (that store, that token) exists and carries the minting `userId`. A token for another
     store finds no entry, an expired or forged token finds none, and a legacy entry without a user is refused.
   - no edge-cache snapshot is taken.

   A signed-in session alone (a merchant of another store, or a super admin browsing as a shopper) never opens a closed
   shop. Only the editor token does.

2. **Mint** (`routes/page-builder.routes.ts`): the entry now also stores `userId` (the minting owner or staff), which
   binds the token to store + user.
3. **Cache headers** (`lib/edge-cache.ts` `setEdgeCache`, the one helper every public catalogue route calls): a request
   with the token header gets `Cache-Control: private, no-store` and `Vary: x-builder-preview-token`, and no edge-fill
   headers.
4. **Storefront** (`apps/web/src/lib/owner-preview-fetch.ts`): on the home, collection and product pages, the canvas
   token is forwarded on the catalogue reads, and those reads use `cache: 'no-store'` instead of the tagged Next data
   cache. Without a token, nothing changes.

API Redis (`getCached`) keys are per store id. A shopper can only reach them after the store resolves, which never
happens for a closed shop. After opening, the data is the same public catalogue, invalidated on every write.

## Tests

- `apps/api/workers-test/closed-shop-owner-preview.test.ts` (workerd + D1). It covers:
  - the owner gets products and categories, by id and by host, with `private, no-store`;
  - a shopper is refused before and after the owner's read (nothing served from a cache);
  - another merchant is refused with a session alone, with their own token, or when minting for this store (403);
  - a mixed id/host is refused, and so is a forged token;
  - a cart write with the token is refused.
- `tests/unit/closed-shop-owner-preview.test.ts` covers:
  - an expired token (its Redis entry is gone);
  - a token without its user;
  - a token for another store;
  - a suspended shop;
  - writes and non-catalogue paths;
  - the cache headers, the edge key, and the storefront fetch options.

## Review follow-up (independent review of #1457)

- **The token stays out of every telemetry sink.** The canvas token travels in the page address (`?_builder=`) and in
  the `x-builder-preview-token` header, so the reviewer found it could reach Sentry, PostHog and, with consent, the ad
  pixels. `_builder` and `_layoutDraft` (the other editor token in the page address) are now private keys in the
  Store's scrub layer (`packages/shared/src/utils/sentry-url-scrub.ts`). That layer runs ahead of the foundation scrub
  in every Sentry hook (event, breadcrumb, spans, transaction, recorded headers) and in the PostHog `before_send`.
  `urlCarriesSensitiveQuery` turns them on, so the Meta, Google and TikTok pixels stay off a canvas page. The header is
  redacted in any recorded header map.
- **Where the change lives.** The foundation `observe/url-scrub.ts` is byte-pinned by `foundation.lock.json` and is
  left unchanged. The keys should move to the foundation list in its next release. Test:
  `packages/shared/src/__tests__/preview-token-scrub.test.ts`.
- **The token lifetime stays at 1 h.** The editor (`BuilderEditor.tsx`) mints one token when it opens and reuses it on
  every canvas reload, with no re-mint. With 15 minutes, an editing session longer than 15 minutes would make every
  canvas reload 404 on a closed shop and lose the draft view. A shorter lifetime needs a re-mint on reload first.

## Residual risk

- If a staff member is removed, their already-minted token keeps working for up to 1 h (the TTL), for catalogue reads of
  that one closed shop only. Membership is not re-checked when the token is used.
- A super admin can mint from the editor (an existing guard). That is not a new capability, because super admins already
  read the catalogue through admin routes.
