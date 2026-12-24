import { reportersWithFileStart } from '../../scripts/ci/vitest-file-start-reporter.mjs';
import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { doOutbound, doOutboundWorker } from './workers-test/fixtures/do-outbound';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const booksRunbook = (name: string) =>
  readFileSync(here(`../../docs/runbooks/books-self-correct/${name}.sql`), 'utf8');

/**
 * G11: the DB-less integration lane. Real StoreDO (SQLite), D1 and R2 bindings on local workerd
 * (Miniflare), no Postgres, no built bundle. Runs on the Umbra runner via `npm run cf:test:do -w apps/api`
 * (CI job `workerd-integration`). The lane that DOES need Postgres + the built Worker stays
 * vitest.workers.config.mts (`cf:test`).
 */
export default defineConfig(async () => {
  // hub-fanout.test.ts: the REAL platform D1 schema (the directory the super-admin fan-out reads), applied by the test.
  const platformMigrations = await readD1Migrations(
    here('../../packages/cf-schema/migrations/platform')
  );
  return {
    plugins: [
      cloudflareTest({
        main: here('./workers-do/entry.ts'),
        miniflare: {
          compatibilityDate: '2026-08-01',
          compatibilityFlags: ['nodejs_compat'],
          // No way out to the internet: what a test did not stub is recorded and fails it (workers-do/outbound-setup.ts).
          outboundService: 'outbound-stub',
          serviceBindings: { OUTBOUND_GUARD: doOutbound },
          workers: [doOutboundWorker],
          // N-9: envelope key for the encrypted customer-credential backup (test value only)
          bindings: {
            CARD_REPORT: process.env.CARD_REPORT ?? '',
            CUSTOMER_AUTH_BACKUP_KEY: Buffer.alloc(32, 7).toString('base64'),
            // the saved-card token is stored encrypted (addon-renewal-d1.test.ts); test value only
            ENCRYPTION_KEY: '0000000000000000000000000000000000000000000000000000000000000000',
            TEST_PLATFORM_MIGRATIONS: platformMigrations,
            // books-outbox.test.ts runs the runbook's undo and its read-only queries as they are written there
            TEST_BOOKS_RUNBOOK: {
              undo: booksRunbook('undo-triggers'),
              oldKeys: booksRunbook('count-old-key-entries'),
              notInBooks: booksRunbook('refunds-not-in-books'),
            },
            // workers-do/shopify-import.test.ts: the real S3 client of StorageService, pointed at a host the test routes to R2
            STORAGE_ENDPOINT: 'https://s3-stub.test',
            STORAGE_ACCESS_KEY: 'k',
            STORAGE_SECRET_KEY: 's',
            STORAGE_BUCKET: 'uploads',
            STORAGE_PUBLIC_URL: 'https://media.test',
          },
          durableObjects: {
            STORE_DO: { className: 'StoreDO', useSQLite: true },
            AUTH_STATE: { className: 'AuthState', useSQLite: true },
            PREMIUM_AI_BUDGET: { className: 'PremiumAiBudget', useSQLite: true },
          },
          r2Buckets: ['STORE_BACKUPS', 'MEDIA_BUCKET', 'CI_BUCKET'],
          d1Databases: ['PLATFORM_DB', 'IDENTITY_DB', 'RESTORE_DB', 'INSTAPAY_DEDUPE_DB'],
          kvNamespaces: ['KV_CACHE'],
        },
      }),
    ],
    resolve: {
      // Workspace packages bundle from source, as in wrangler.jsonc's alias block.
      alias: {
        // the engine subpath first: an alias is a prefix match, and `@ebda/shared` points at a FILE
        '@ebda/shared/smart-layer': here('../../packages/shared/src/smart-layer-kit.ts'),
        '@ebda/shared/observe': here('../../packages/shared/src/observe-kit.ts'),
        '@ebda/shared/wa-v1': here('../../packages/shared/src/foundation/contracts/wa-v1.ts'),
        '@ebda/shared/request-guard': here('../../packages/shared/src/foundation/request-guard.ts'),
        '@ebda/shared/search-franco': here('../../packages/shared/src/search/franco-query.ts'),
        '@ebda/shared/web-search': here('../../packages/shared/src/web-search-kit.ts'),
        // assistant-card-shows-every-value.test.ts loads every assistant tool, and with them most services
        '@ebda/shared/qr/schema': here('../../packages/shared/src/qr/schema.ts'),
        '@ebda/shared/brand': here('../../packages/shared/src/brand/index.ts'),
        '@ebda/shared/contact-enquiry': here('../../packages/shared/src/contact-enquiry.ts'),
        '@ebda/shared/plan-baselines': here('../../packages/shared/src/plan-baselines.ts'),
        '@ebda/shared': here('../../packages/shared/src/index.ts'),
        // storefront-first-party-session.test.ts runs the storefront's /api/v1 proxy route handler on workerd ('@/' = apps/web/src)
        '@': here('../web/src'),
        // hub-fanout.test.ts imports lib/platform-hub (-> billing-d1 -> @ebda/database): from SOURCE, as wrangler.jsonc does,
        // never the CommonJS dist (whose `pg` cannot load on workerd).
        '@sentry/node': here('./src/cf/stubs/sentry-node.ts'),
        '@sentry/profiling-node': here('./src/cf/stubs/sentry-profiling-node.ts'),
        'socket.io': here('./src/cf/stubs/socket-io.ts'),
        '@socket.io/redis-adapter': here('./src/cf/stubs/socket-io-redis-adapter.ts'),
        'rate-limit-redis': here('./src/cf/stubs/rate-limit-redis.ts'),
        imapflow: here('./src/cf/stubs/imapflow.ts'),
        multer: here('./src/cf/stubs/multer-formdata.ts'),
        ioredis: here('./src/cf/stubs/ioredis.ts'),
        pg: here('./workers-do/stubs/pg.ts'),
        '@ebda/database': here('../../packages/database/src/index.ts'),
        '@ebda-src/repo': here('../../packages/repo/src/index.ts'),
        '@ebda-src/cf-schema': here('../../packages/cf-schema/src/store/migrations.generated.ts'),
        '@ebda-src/prisma-meta': here('../../packages/cf-schema/generated/prisma-meta.json'),
      },
    },
    test: {
      globalSetup: [
        '../../tests/global-setup-assistant-assets.ts',
        './workers-test/fixtures/outbound-end-check.ts',
      ],
      include: ['workers-do/**/*.test.ts'],
      setupFiles: ['./workers-do/outbound-setup.ts'],
      testTimeout: 30_000,
      hookTimeout: 30_000,
      reporters: reportersWithFileStart(),
    },
  };
});
