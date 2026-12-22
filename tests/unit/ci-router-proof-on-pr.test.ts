/**
 * ROUTER-PROOF-1: the real-router proof of the emailed links must actually run in CI, inside the existing Builder E2E job (no new
 * workflow), on a pull request that changes what it proves. A proof that never runs is not a guard.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
// @ts-expect-error plain .mjs script, no types
import { ROUTER_PROOF_PATHS, routerProofNeeded } from '../../scripts/ci-affected.mjs';

const ROOT = path.resolve(__dirname, '../..');
const ci = parse(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
const job = ci.jobs['builder-e2e'];
type Step = { name?: string; if?: string; run?: string };
const steps: Step[] = job.steps;
const proof = steps.find(s => s.run?.includes('playwright.router-proof.config.ts'));
const builder = steps.find(s => s.run?.includes('playwright.builder.config.ts'));

describe('router proof in CI', () => {
  it('runs in the Builder E2E job, shard 1 only, on a pull request, when the path filter matched', () => {
    expect(proof).toBeTruthy();
    expect(proof?.if).toContain('matrix.shard == 1');
    expect(proof?.if).toContain("github.event_name == 'pull_request'");
    expect(proof?.if).toContain("needs.changes.outputs.router_proof == 'true'");
  });

  it('is a job of the existing workflow and its output is wired from the path detection', () => {
    expect(ci.jobs.changes.outputs.router_proof).toContain('steps.affected.outputs.router_proof');
    expect(String(job.if)).toContain("needs.changes.outputs.router_proof == 'true'");
    expect(fs.existsSync(path.join(ROOT, 'playwright.router-proof.config.ts'))).toBe(true);
  });

  it('a pull request never runs the builder suite (CI-SPEED-2); every other event does', () => {
    expect(builder?.if).toContain("github.event_name != 'pull_request'");
    expect(builder?.if).not.toContain('builder_e2e'); // CI-SPEED-2: the path-filtered PR run of the builder suite is gone
  });

  it.each([
    'apps/web/src/lib/emailed-token.ts',
    'apps/web/src/app/auth/reset-password/ResetPasswordClient.tsx',
    'apps/web/src/app/auth/verify-email/VerifyEmailClient.tsx',
    'apps/web/src/components/MinimalChrome.tsx',
    'apps/web/src/contexts/LanguageContext.tsx',
    'apps/admin/src/lib/emailed-link.ts',
    'apps/admin/src/components/AdminLanguageSwitcher.tsx',
    'apps/admin/src/app/reset-password/page.tsx',
    'package-lock.json',
    'apps/web/package.json',
    'tests/router-proof/router.e2e.ts',
    'playwright.router-proof.config.ts',
  ])('%s triggers it', file => expect(routerProofNeeded([file])).toBe(true));

  it.each([
    'apps/web/src/app/products/page.tsx',
    'apps/api/src/services/auth.service.ts',
    'docs/readme.md',
    'tests/unit/password-policy.test.ts',
  ])('%s does not', file => expect(routerProofNeeded([file])).toBe(false));

  it('lists every file the suite imports from the storefront', () => {
    const fixture = fs.readFileSync(
      path.join(ROOT, 'tests/router-proof/fixture/app/auth/reset-password/page.tsx'),
      'utf8'
    );
    expect(fixture).toContain('apps/web/src/lib/emailed-token');
    expect(
      ROUTER_PROOF_PATHS.some((re: RegExp) => re.test('apps/web/src/lib/emailed-token.ts'))
    ).toBe(true);
  });
});
