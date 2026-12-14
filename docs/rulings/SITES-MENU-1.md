# SITES-MENU-1

Ruling SITES-MENU-1 (Ahmad 2026-12-08, "in the store marketing site, the menu doesn't look good") - under 1200px the Menu of ebda.app, help, docs and status is ONE sheet as wide as the screen, hanging from the 64px header row: it fills a phone; from 640px its groups stand side by side over a dimmed page. The page behind does not scroll (`:has`, no script). The Menu button has no box, turns into a cross when open, and stands at the outer edge. Nothing is pinned inside: this replaces the pinned CTA + WhatsApp pair of NAV-MENU-ACTIONS-1; language and WhatsApp are plain rows at the end. Up to 440px the Menu also has search (the bar has no room) and, on an Ebda Chat page, that page's own CTA, which no phone showed before. From 1200px the product bar no longer repeats the row above it: the product's name is marked there as the current one, and the Store's second Pricing link is hidden. All header links are 44px high.

Source: `SITE_NAV_PANEL_CSS` in `packages/shared/src/brand` (mirrored in marketing `globals.css`, kept equal by `tests/unit/site-nav-shared.test.ts`); marketing extras in `chrome.css`. Guard: `tests/marketing-layout/menu-open.spec.ts` (browser; not run by a CI workflow today).

Ruling SITES-NO-CRM-ERP-1 (Ahmad 2026-12-08, "I see to remove the CRM and ERP, okay") - no public header, menu, footer or site map names Ebda CRM or Ebda ERP; supersedes COMING-SOON-CRM-ERP-1 for those places. `crm.ebda.app` and `erp.ebda.app` are unchanged. Guard: `tests/unit/public-nav-no-crm-erp.test.tsx`.

Cost if wrong: one revert of the shared block and the marketing header.
