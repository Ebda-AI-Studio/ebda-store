import { activePersonalisation, cleanNote, stripNote } from '@ebda/shared';

/**
 * Resolve a customer's personalisation note against the product's config.
 * Off / no config → the note is dropped (null) so it can never split a line
 * on a product that does not take one. On → required and maxLength enforced
 * here, server-side; the PDP's disabled button is only a convenience.
 * Returns the error code instead of throwing so the bulk sync can skip a line.
 */
export function resolveLineNote(
  personalisation: unknown,
  raw: unknown
): { note: string | null } | { error: 'PERSONALISATION_REQUIRED' | 'PERSONALISATION_TOO_LONG' } {
  const cfg = activePersonalisation(personalisation);
  if (!cfg) return { note: null };
  // Length is checked on the full (stripped, trimmed) text BEFORE the 200 cap:
  // capping first silently cut a 250-char note to 200 and accepted it when
  // maxLength was 200.
  const full = stripNote(raw);
  if (!full) return cfg.required ? { error: 'PERSONALISATION_REQUIRED' } : { note: null };
  if (full.length > cfg.maxLength) return { error: 'PERSONALISATION_TOO_LONG' };
  return { note: cleanNote(full) };
}
