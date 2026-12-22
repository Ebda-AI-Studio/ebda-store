#!/usr/bin/env node
/**
 * STARTUP-REAL-NUMBER-1221: reads Cloudflare's own "Worker Startup Time: N ms" line from `wrangler deploy` output.
 *   node scripts/ci/startup-time-gate.mjs <wrangler-deploy.log>
 * >= WARN_MS -> ::warning, >= FAIL_MS -> ::error and exit 1, line missing -> ::warning (never a silent pass).
 * It only alerts (red check + the deploy failure alert); the rollback decision stays with deploy-guard's live probes.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const WARN_MS = 400;
export const FAIL_MS = 600;

/** The startup time in ms from wrangler output, or null when there is no such line. The LAST match wins. */
export function parseStartupMs(text) {
  const all = [
    ...String(text ?? '').matchAll(/Worker Startup Time:\s*([0-9]+(?:\.[0-9]+)?)\s*ms/gi),
  ];
  return all.length ? Number(all[all.length - 1][1]) : null;
}

/** @returns {{ level: 'ok'|'warning'|'error', ms: number|null, message: string }} */
export function startupVerdict(text) {
  const ms = parseStartupMs(text);
  if (ms === null)
    return {
      level: 'warning',
      ms,
      message:
        'no "Worker Startup Time: N ms" line in the wrangler deploy output: Cloudflare startup time NOT checked',
    };
  if (ms >= FAIL_MS)
    return {
      level: 'error',
      ms,
      message: `Worker startup ${ms} ms is at or over ${FAIL_MS} ms (Cloudflare's real number): trim the global scope`,
    };
  if (ms >= WARN_MS)
    return {
      level: 'warning',
      ms,
      message: `Worker startup ${ms} ms is at or over ${WARN_MS} ms (fails the check at ${FAIL_MS} ms)`,
    };
  return { level: 'ok', ms, message: `Worker startup ${ms} ms (warn ${WARN_MS}, fail ${FAIL_MS})` };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let text = '';
  try {
    text = readFileSync(process.argv[2], 'utf8');
  } catch {
    /* no log: the verdict below is the "not checked" warning */
  }
  const v = startupVerdict(text);
  if (v.level === 'ok') console.log(v.message);
  else console.log(`::${v.level} title=Worker startup time::${v.message}`);
  process.exit(v.level === 'error' ? 1 : 0);
}
