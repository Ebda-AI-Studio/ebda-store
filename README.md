# Ebda Store (ابدأ ستور)

Self-serve, Shopify-style store builder for Egypt, by **Ebda AI Studio**. Sign up, set up your store at `<slug>.myebda.com`, then bring your own domain when you are ready. Arabic-first (RTL) with English, EGP pricing, and Egyptian payments and shipping behind pluggable interfaces.

> **Source-available under the [PolyForm Noncommercial License 1.0.0](./LICENSE).** Commercial use is not permitted. Copyright (c) 2026 Ebda AI Studio.

## Where things live

| Host                                                | What                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------ |
| `ebda.app`                                          | Product site (`apps/marketing`)                                          |
| `ebdaaistudio.com`                                  | Company site (`apps/company`)                                            |
| `store.ebda.app`                                    | Merchant dashboard (`apps/admin`)                                        |
| `<slug>.myebda.com` + custom domains                | Storefronts (`apps/web`)                                                 |
| `orders.ebda.app`                                   | Orders PWA for fulfilment staff (`apps/orders`)                          |
| `api.ebda.app`                                      | API (`apps/api`)                                                         |
| `docs.ebda.app`, `help.ebda.app`, `status.ebda.app` | Developer docs, help centre, status page (`apps/docs`, `help`, `status`) |
| `accounts.ebda.app`                                 | Shared identity service, one login for every product (`apps/accounts`)   |
| `chat.ebda.app`                                     | Ebda Chat, in its own repository                                         |

Brand identity (name, colours, fonts, domains, sender addresses, legal URLs) is a single source of truth: `BRAND` in `packages/shared/src/brand/index.ts`, imported from `@ebda/shared`. Do not re-hardcode those values; `tests/unit/no-force-branding.test.ts` fails on any inherited brand, tenant, domain, country or currency string anywhere in the tracked repository (migration history excepted).

## Repository layout

```
apps/
  api/        API (Express on a Cloudflare Worker)
  web/        Next.js storefront
  admin/      Next.js merchant dashboard
  orders/     Next.js orders PWA
  accounts/   Identity service (own Worker and D1 database)
  marketing/  ebda.app
  company/    ebdaaistudio.com
  docs/  help/  status/
packages/
  cf-schema/  Database schema in production: one Durable Object per store, and the platform D1 database
  repo/       Store data access over the Durable Object
  database/   Prisma schema (cf-schema is generated from it) and the query wrappers
  shared/     Types, schemas, money/tax helpers, brand (BRAND)
  site-kit/   Build and checks of the docs and help sites
  ui/         Shared React components
  cf-migrate/ The move from Postgres to Cloudflare
docs/
  ebda/       Plans, research, design, CI (several pages are from October 2026)
```

Production runs on Cloudflare: Workers, Durable Objects and D1. There is no Postgres in production; the Prisma migrations are history.

Workspace packages use the `@ebda/*` scope. The `FORCE_*` environment variable names are inherited internal identifiers and are intentionally unchanged for now.

## Develop

Node 22.

```bash
HUSKY=0 npm ci
npm run build -w packages/database && npm run build -w packages/shared   # dist/ is needed by typecheck + tests
npm run typecheck
npm run lint
npm run test:unit
npm run dev:web      # or dev:api / dev:admin / dev:orders
```

Commits use lowercase conventional-commit subjects (commitlint). Money is integer minor units; tenant isolation rules are in [CLAUDE.md](./CLAUDE.md) and `docs/RULINGS.md`.

## Capability registry

Every feature is registered in `capabilities/` and checked by four guards plus a help guard (`tests/unit/capability-*.test.ts`); see CONTRIBUTING.md, "How a new feature joins the capability registry".

## More

- Live status of the services: [status.ebda.app](https://status.ebda.app)
- CI and deploys: [docs/ebda/ci.md](./docs/ebda/ci.md)
- First program plan, October 2026 (history): [docs/ebda/plans/2026-10-03-ebda-program-plan.md](./docs/ebda/plans/2026-10-03-ebda-program-plan.md)
- Brand brief: [docs/ebda/brand/ebda-brief-v2.html](./docs/ebda/brand/ebda-brief-v2.html)
