#!/usr/bin/env node
// Thin wrapper (F10): the required-check derivation is vendored from the foundation as scripts/foundation/merge-gate-required.mjs; never edit that
// copy. The Store adds the AI review by name, because the derivation cannot see it: `AI review` is a commit status written by a `workflow_run`
// job, and `AI review request` is skipped on a draft. Without these a ready PR whose review never started would look green.
// Run directly it prints the JSON array that scripts/ci/merge-gate.sh hands to the gate.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { requiredChecks as derivedChecks } from '../foundation/merge-gate-required.mjs';

export { parseWorkflow } from '../foundation/merge-gate-required.mjs';

export const REVIEW_CHECKS = ['AI review', 'AI review request'];

export const requiredChecks = dir => {
  const review = existsSync(join(dir, 'ai-review-request.yml')) ? REVIEW_CHECKS : [];
  return [...new Set([...derivedChecks(dir), ...review])].sort();
};

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  console.log(JSON.stringify(requiredChecks(process.argv[2] ?? '.github/workflows')));
}
