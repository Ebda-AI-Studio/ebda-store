/**
 * The records the assistant's unit tests talk about have names of their own: every id exists and reads like nothing else. The real reads and the same-name cases run
 * on the real store in apps/api/workers-do/assistant-card-shows-every-value.test.ts.
 */
export const identityRows = async (
  _storeId: string,
  kind: string,
  where: { id?: { in: string[] } } = {}
): Promise<Array<Record<string, unknown>>> =>
  (where.id?.in ?? (kind.startsWith('product') ? [] : (known[kind] ?? []))).map(x =>
    typeof x === 'string' ? { id: x, name: `name of ${x}` } : x
  );
/** Categories, offers and areas are read as whole lists: a test names the ones it uses. */
export const known: Record<string, Array<string | Record<string, unknown>>> = {};
