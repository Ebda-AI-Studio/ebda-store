// The marker that fences closing an account against creating a store (Ruling ACCOUNT-CLOSE-2). Each write is ONE statement on the
// platform D1 with its condition inside, so a claim and a store insert never both win. Caller: apps/api/src/lib/account-closing-fence.ts.

/** The slice of a D1 binding these statements use (D1Database / a test double). */
interface D1Fence {
  prepare(sql: string): {
    bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> };
  };
}

/** Writes the marker `key` only while `userId` owns no live store. False: nothing was written. Repeatable. */
export async function claimClosingMarker(
  d1: D1Fence,
  a: { id: string; key: string; userId: string }
): Promise<boolean> {
  const row = await d1
    .prepare(
      `INSERT INTO "system_settings" ("id", "key", "value", "category", "is_public")
       SELECT ?, ?, 'true', 'account_closing', 0
       WHERE NOT EXISTS (SELECT 1 FROM "stores" WHERE "owner_id" = ? AND "deleted_at" IS NULL)
       ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value"
       RETURNING "key"`
    )
    .bind(a.id, a.key, a.userId)
    .first<{ key: string }>();
  return row !== null;
}

export async function hasClosingMarker(d1: D1Fence, key: string): Promise<boolean> {
  const row = await d1
    .prepare('SELECT 1 AS yes FROM "system_settings" WHERE "key" = ?')
    .bind(key)
    .first<{ yes: number }>();
  return row !== null;
}

export async function dropClosingMarker(d1: D1Fence, key: string): Promise<void> {
  await d1.prepare('DELETE FROM "system_settings" WHERE "key" = ?').bind(key).run();
}
