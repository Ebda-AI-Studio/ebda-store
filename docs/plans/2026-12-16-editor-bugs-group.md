# Editor bugs group (2026-12-16), one PR

Source: register FOUND row (verifier3, Amelia, 2026-12-16): (a) footer overwrite data loss, (b) History restore, (c) member price on list cards.
Branch `fix/editor-bugs-1216`. Order: (a) data loss first, then (b), then (c). Each bug: a test that fails on main first, then the fix.

## (a) Footer: editing one link overwrites the live links (DATA LOSS)

Root cause. A store with no `settings.footerLinks` shows its MAIN NAVIGATION in the footer (templates fall back: `apps/web/src/templates/dahab/Footer.tsx:5,142`, `resolveFooterSections` returns `[]` when unset, `apps/web/src/templates/shared/display-helpers.ts:148-158`).
The visual editor does not know that: when a column is unset it seeds the rows from hard-coded `DEFAULT_COLUMNS` (`apps/admin/src/app/stores/[id]/builder/_components/ChromeContentPanel.tsx:85-89`, used at the `initial=` of each `LinkList` in the footer branch, ~line 525; `rowsFrom(..., fallback)` at :60-73). Those defaults (`FooterLinksEditor.tsx:64-83`: New Arrivals, Best Sellers, On Sale, plus Help and Company columns) are not what the shopper sees.
The first edit commits the whole seeded column (`onCommit -> footer({[col]: toStored(rows)})`), and publish writes it per column (`packages/shared/src/builder/chrome-draft.ts` `applyChromePatch`, `for (const col of FOOTER_COLUMNS)`), replacing what the shopper saw (Products, Categories, Contact, Bundles).

Fix. The editor seeds an UNSET footer column with what the storefront actually renders:

- `shop` (unset): the live `navMenu` first 6 items (same slice as the templates), mapped `label -> name`; if `navMenu` is also unset, the same default menu the storefront uses (`DEFAULT_MENU`).
- `support`, `company` (unset): empty list, so no phantom Help/Company columns appear. Nothing is written for a column the merchant never edited (the patch carries only the edited column already).
- Add a one-line hint under an unseeded column ("shown from your main menu until you edit it") in the existing builder.settings i18n (en + ar, Egyptian).
  Stored columns behave as before. The classic `FooterLinksEditor` is not touched (it has its own load guard).

Test (fails before). `SettingsPanel.header-footer-content.test.tsx` (or a new `ChromeContentPanel.footer-seed.test.tsx`): live settings with `navMenu` of 4 items and NO `footerLinks`; render the footer panel, edit the first link name, assert `onChange` payload `footerLinks.shop` equals the 4 nav items (renamed first) and has no `support`/`company` key. On main it carries the 5 defaults. Second test: stored `footerLinks.shop` is untouched by the seed.

## (b) History > Restore does not revert theme colours or footer links

Root cause. Rollback re-publishes the target revision's document (`apps/api/src/services/page-builder.service.ts:1140-1205`, `rollbackToRevision -> publishNewRevision -> applyPublishedLayout`, theme/typography/chrome patches applied at :701-752). A revision only carries a theme or typography snapshot when its draft had a patch (`publishedThemeData`, :555-570, `if (!doc.theme && !typography) return {}`), and it never snapshots `chrome` at all (header/footer links; the header comment :31-36 says a revision without `theme` "leaves the live theme alone"). So restoring v10 (published before the rose preset and the footer rename) has nothing to restore for colours or footer; only layout changes. Not a bug in the apply, a bug in what a revision records.

Fix (forward-only, expand-only, no migration: the snapshot rides the existing `document` JSON).

- At EVERY publish, `publishedThemeData` also records the full editor-managed `theme`, `typography` and `chrome` (footer columns, navMenu, utilityBar) as live-after-publish, even when the draft had no patch. Rollback then re-applies them through the existing `applyThemePatch` / `applyTypographyPatch` / `applyChromePatch` (merge, so keys the editor does not manage stay).
- Legacy revisions (published before this change) have no snapshot: rollback still works for layout, and the response carries `restored: { layout: true, theme: false, chrome: false }`; the History dialog shows "colours and footer links were not saved with this version" (en + ar) instead of implying a full rollback. Be honest: v10 on Amelia stays layout-only; the fix works for every version published after deploy.
- Doc size: bounded by existing `docBytes` limit; theme and chrome are small. Check the cap in the test.

Tests (fail before). `apps/api` workers-test (D1 runtime, repo rule M11) for page-builder: publish A (theme P1, footer F1) -> publish B (theme P2 patch, footer F2) -> rollback to A -> live `stores.theme`/`settings.footerLinks` equal P1/F1. Also: publish X with NO theme patch, publish Y with a theme patch, rollback to X restores the pre-Y theme (this is the Amelia case; fails on main). Legacy-revision test asserts the `restored` flags and the layout-only result.

## (c) Product list cards show the retail price to an approved wholesale member

Root cause. Cards render `product.price` from the cached, buyer-agnostic list response (`apps/web/src/templates/shared/StorefrontProductCard.tsx` via `pricing.displayPrice`; the list item `apps/web/src/app/products/ProductListItem.tsx:240-253`). Only the PDP resolves the buyer's price, client-side after mount, from `POST /public/pricing/resolve` (`B2bPdpPanel.tsx`, `apps/api/src/routes/wholesale.routes.ts:88-150`). Lists never call it, by design (cacheable HTML must stay retail).

Fix. Same pattern as the PDP, no change to cached responses:

- New hook `useBuyerListPrices(productIds)` (in `apps/web/src/lib/` next to `b2b-tiers.ts`): signed-in only, batches the visible ids (the endpoint allows 50 items) with qty 1, one request per page via a small page-level provider (`BuyerListPricesProvider` around the product grids: products page, builder sections that render cards), cached per session, fail-silent.
- `StorefrontProductCardSwitch` (the single hand-over point, :715-724) reads the provider and, when the buyer's price is lower than retail, passes the card the member price with the retail price as the struck-through compare price and a small "wholesale price" label (`سعر الجملة` Egyptian copy). Retail shoppers and signed-out visitors: no request, nothing changes. Price order and cart/checkout untouched (the server already prices them).
- Variant products: use the resolver's per-product answer for the default variant only; if the answer is a range, keep the retail "from" display (do not invent a number).

Tests (fail before). Web unit: card inside the provider with a mocked `resolvePrices` answering 5,580 for a 6,200 product renders 5,580 + struck 6,200 + label; signed-out renders retail and makes zero calls; resolver answer for another product id is ignored. Existing `b2b-tiers` tests stay green.

## Not changing

Storefront footer templates, `applyChromePatch` merge rules, the cart/checkout pricing, the wholesale resolve endpoint, the classic footer editor.

## Verify live after merge (owed, not claimed)

(a) Amelia: footer Content tab shows the 4 live links; rename one; publish; the other three survive. (b) publish two versions with different presets, restore the first, colours revert. (c) lordxq8 on `/en/products`: Signal Signet Ring 5,580.
