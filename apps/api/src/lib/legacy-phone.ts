import { isPlausiblePhone, isUnchangedLegacyPhone } from '@ebda/shared';

/**
 * Edit endpoints (profile, saved address, merchant contact, location, user): the client sends the whole form back, so an
 * old record whose phone does not meet today's rule (G12) comes back UNCHANGED. That is not a change to the phone, so it
 * must not fail the write. Returns the body without the phone keys that are an unchanged invalid legacy value; everything
 * else (a changed value, a valid value, blank) is left for the schema. `load` runs ONLY when such a candidate exists, so
 * the normal path costs no read.
 */
export async function omitUnchangedLegacyPhones<B>(
  body: B,
  keys: readonly string[],
  load: () => Promise<Record<string, unknown> | null | undefined>
): Promise<B> {
  if (!body || typeof body !== 'object') return body;
  const rec = body as Record<string, unknown>;
  const candidates = keys.filter(
    k =>
      typeof rec[k] === 'string' &&
      (rec[k] as string).trim() !== '' &&
      !isPlausiblePhone(rec[k] as string)
  );
  if (candidates.length === 0) return body;
  const stored = await load();
  if (!stored) return body;
  const next: Record<string, unknown> = { ...rec };
  for (const k of candidates) if (isUnchangedLegacyPhone(rec[k], stored[k])) delete next[k];
  return next as B;
}
