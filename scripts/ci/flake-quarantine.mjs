// Reads scripts/ci/flake-quarantine.json. Used by vitest.config.ts to skip quarantined files in PR and queue lanes.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'flake-quarantine.json');
export const MAX_QUARANTINE_DAYS = 30;

export function loadQuarantine() {
  return JSON.parse(readFileSync(FILE, 'utf8')).entries ?? [];
}

/** Files to exclude now: unexpired entries only (an expired one runs again, and its test goes red). */
export function quarantinedFiles(now = new Date(), entries = loadQuarantine()) {
  return entries.filter(e => new Date(`${e.expires}T23:59:59Z`) >= now).map(e => e.file);
}
