import { isBrandHost } from '@ebda/shared';

/**
 * The importer's own URL rules, applied to the source store, to every image URL the source names and to EVERY redirect hop of both:
 * https on the default port only (443) and never one of our own hosts (a source must not be able to point the importer at the
 * platform's own origins). Kept out of safe-fetch.ts on purpose: other callers of safe-fetch (logos, webhooks) have their own rules.
 */
export function importerUrlProblem(u: URL): string | null {
  if (u.protocol !== 'https:') return 'only https is accepted';
  if (u.username || u.password) return 'credentials in URL';
  if (u.port && u.port !== '443') return 'custom port';
  if (isBrandHost(u.hostname.toLowerCase().replace(/\.$/, ''))) return 'own host';
  return null;
}

/** Throws the same `SSRF_BLOCKED` error the generic guard throws, so callers treat it as "refused before any connection". */
export function assertImporterUrl(u: URL): void {
  const why = importerUrlProblem(u);
  if (why) throw new Error(`SSRF_BLOCKED: importer rule: ${why}`);
}
