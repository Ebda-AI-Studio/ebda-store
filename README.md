# Ebda Store (ابدأ ستور)

**Ebda Store** is a self-service online store builder for Egypt from **Ebda AI Studio**. Merchants customize their storefront, manage products and orders, and set up local payments and delivery from the dashboard. Storefronts support Arabic with right-to-left layouts, English, and prices in Egyptian pounds. The dashboard includes AI tools for drafting and translating product copy.

> **Source-available under the [PolyForm Noncommercial License 1.0.0](./LICENSE).** Commercial use is not permitted. Copyright (c) 2026 Ebda AI Studio.

## Where things live

| Host                                                | What                                                  |
| --------------------------------------------------- | ----------------------------------------------------- |
| `ebda.app`                                          | Ebda Store product site (`apps/marketing`)            |
| `ebdaaistudio.com`                                  | Ebda AI Studio company site (`apps/company`)          |
| `store.ebda.app`                                    | Merchant dashboard (`apps/admin`)                     |
| `<slug>.myebda.com` and merchant domains            | Storefronts (`apps/web`)                              |
| `orders.ebda.app`                                   | Order management for fulfilment staff (`apps/orders`) |
| `api.ebda.app`                                      | Store API (`apps/api`)                                |
| `docs.ebda.app`, `help.ebda.app`, `status.ebda.app` | Developer docs, help centre, and service status       |
| `accounts.ebda.app`                                 | Shared sign-in (`apps/accounts`)                      |
| `chat.ebda.app`                                     | Ebda Chat (separate repository)                       |

Brand names, domains, colours, fonts, and sender addresses come from `BRAND` in `packages/shared/src/brand/index.ts`.

## Repository layout

```text
apps/
  accounts/   Shared sign-in
  admin/      Merchant dashboard and storefront editor
  api/        Store API and background jobs
  company/    Ebda AI Studio site
  docs/       Developer docs site
  help/       Help centre
  marketing/  Ebda Store product site
  orders/     Order-management app
  status/     Service status site
  web/        Storefronts and checkout
packages/
  cf-migrate/ Data migration tooling
  cf-schema/  Platform and per-store database schemas
  database/   Schema source and database helpers
  repo/       Store data access
  shared/     Types, schemas, brand, and commerce helpers
  site-kit/   Shared tooling for the docs and help sites
  ui/         Shared UI components
docs/
  ebda/       Product plans, research, and design notes
```

## Development

Use Node 22. See [environment configuration](./docs/ENVIRONMENT.md) for local setup and [contributing](./CONTRIBUTING.md) for the capability registry and repository checks.

```bash
HUSKY=0 npm ci
npm run build -w packages/database
npm run build -w packages/shared
npm run dev:web  # or dev:api, dev:admin, dev:orders
```

See [CI and deploys](./docs/ebda/ci.md) for the repository's checks and [status.ebda.app](https://status.ebda.app) for service status.
