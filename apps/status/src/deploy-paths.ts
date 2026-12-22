// What scripts/ci/deploy-plan.mjs decides from, copied: that script is not part of this Worker's bundle.
// tests/unit/status-deploy-paths.test.ts holds the copy equal to the deploy workflows and to deploy-plan.mjs. Only the brand config is
// imported (hosts are written there and nowhere else).
import { BRAND_API_URL } from '../../../packages/shared/src/brand/index';

/** Apps that are compared: where each says which commit it serves, and the `paths:` of its cf-<app>-deploy.yml. */
export const WATCHED_APPS: Readonly<
  Record<string, { health: string; paths: readonly string[] } | undefined>
> = {
  api: {
    health: `${BRAND_API_URL}/health`,
    paths: [
      'apps/api/**',
      'apps/help/content/**',
      'capabilities/**',
      'packages/**',
      'package.json',
      'package-lock.json',
      'scripts/ebda-cf-api-config.mjs',
      'scripts/ci/deploy-guard.mjs',
      'scripts/ci/workerd-smoke.*',
    ],
  },
};
/** These report a commit at /health too, but their path lists are not copied here yet, so they are NOT compared. */
// pq-allow(unused-export): tests/unit/status-deploy-paths.test.ts holds these two lists against the deploy workflows
export const RULES_NOT_COPIED = ['web', 'admin', 'accounts', 'orders'];
/** The static sites say no version yet (register row 3829), so they are NOT compared. */
// pq-allow(unused-export): as above
export const NO_VERSION_YET = ['company', 'docs', 'help', 'marketing', 'status'];
/** Said in every message of the comparison, so nobody believes the other apps are watched. */
export const NOT_COMPARED = `Not compared: ${[...RULES_NOT_COPIED, ...NO_VERSION_YET].join(', ')}.`;

const NOT_BUNDLE_INPUTS = [/^scripts\/ci\/deploy-guard\.mjs$/, /^scripts\/ci\/workerd-smoke\./];

function globToRegExp(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`);
}

/**
 * Whether any changed file is one the app is built from. A change to package-lock.json alone does not count: telling whether it
 * reaches the app needs both lockfiles, so that case stays with the GitHub check (cf-deploy-gap.yml).
 */
export function touchesApp(paths: readonly string[], files: readonly string[]): boolean {
  const built = paths.map(globToRegExp);
  return files.some(
    f =>
      f !== 'package-lock.json' &&
      !f.startsWith('.github/') &&
      !NOT_BUNDLE_INPUTS.some(r => r.test(f)) &&
      built.some(r => r.test(f))
  );
}
