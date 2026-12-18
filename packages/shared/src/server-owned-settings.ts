/**
 * Keys of the merchant-writable `stores.settings` JSON that the SERVER owns. Settings are written by
 * the store owner through the store create/update routes with arbitrary keys, so anything that is an
 * entitlement or a link state must never live in there: a merchant could switch it on.
 *
 * `ebdaWhatsApp` was the (never shipped) home of the Ebda Chat link flag; the link now lives in
 * the server-only `store_whatsapp_links` table. The key stays reserved so no client can plant it and
 * no old reader can be fooled by it. (The legacy bridge's receiver-URL key was reserved here too until
 * the bridge was deleted, Ruling WA-LEGACY-1; nothing reads it any more.) Swept 2026-10-25:
 * no other server-owned flag lives in settings (plan, limits, feature flags and verification state
 * are columns / StoreFeature rows).
 *
 * `goldAllowDeferredPayment` (Ruling SHARIA-GOLD-1) is a merchant choice that needs an explicit confirm and
 * an audit row, so it is written only by `PUT /stores/:id/gold-rates/payment-policy`, never the generic route.
 *
 * `accountingLock` (ACCT-AUDIT-4) is the closed-month boundary `{ through: 'YYYY-MM-DD', untilMs }`; it is written only by
 * `PUT /stores/:id/finance/period-lock` (audit row), because a generic settings save must never reopen a closed month.
 *
 * `mcpWriteEnabled` (BE:S-8, Ruling FP-1) is the merchant's MCP write switch: it is written only by
 * `PUT /stores/:id/integrations/merchant-mcp/write-switch` (audit row; one atomic `jsonb_set` statement on a Postgres store, a write-time read-merge on a Durable Object store, Ruling FP-5), never the generic route.
 *
 * `agentApproval` (AGENT-MERCHANT-RULE-1) holds the merchant's limits for what their assistant may change without asking (price drop %, coupon
 * size, products per hour). It is written only by `PUT /stores/:id/integrations/agent-activity/settings` (clamped to fixed bounds, merchant session
 * only), never the generic route: a stale or hostile whole-settings copy must not widen what an assistant may do unasked.
 *
 * `deletionRequest` (Ruling STORE-LIFECYCLE-1) is the owner's scheduled store deletion (id, 14-day `executeAfter`, state): written only by the
 * owner-only `/stores/:storeId/deletion` routes behind a confirm token + typed slug, so a stale whole-settings copy can neither plant nor
 * revert a cancel.
 *
 * `autoRecommendationsEnabled` is the merchant's switch for automatic product recommendations (absent = on): written only by
 * `PUT /stores/:id/recommendations/auto-setting`, never the generic route, so a stale whole-settings copy cannot flip it back.
 *
 * `assistantMode` (Smart Layer rollout, default off) is the assistant's per-store stage: only a super admin sets it, through
 * `PUT /admin/assistant/stores/:storeId/mode` (`StoreService.setAssistantMode`), never the generic route: a merchant who could write it would
 * switch their own assistant on past the rollout and the release gate.
 *
 * `emailMeNewOrdersSince` is the moment "Email me every new order" was switched on, written by `clientSettingsPatch` below: the
 * owner is mailed about orders placed from then on, never about older ones.
 *
 * `suspendedWhileClosed` (DELIVERY-PRICE-BEFORE-OPEN-1) says that a super admin suspended a store that was not open, so lifting
 * the suspension publishes it and needs a delivery price: written only by `guardStatusChange` (apps/api store-opening.ts).
 */
export const SERVER_OWNED_SETTINGS_KEYS = [
  'ebdaWhatsApp',
  'goldAllowDeferredPayment',
  'mcpWriteEnabled',
  'agentApproval',
  'accountingLock',
  'assistantMode',
  'autoRecommendationsEnabled',
  'deletionRequest',
  'emailMeNewOrdersSince',
  'suspendedWhileClosed',
] as const;

/**
 * The server-owned keys that are ordinary merchant FLAGS echoed back by every page that still PUTs a whole copy of
 * `store.settings` (the stale-copy pattern behind BE:F-2). A generic write drops them SILENTLY (the dedicated route owns the
 * value); only the keys NOT listed here (`ebdaWhatsApp`, a planted platform link) are refused with a 400.
 */
export const ECHOED_SERVER_OWNED_KEYS: readonly string[] = [
  'goldAllowDeferredPayment',
  'mcpWriteEnabled',
  'agentApproval',
  'accountingLock',
  'assistantMode',
  'autoRecommendationsEnabled',
  'deletionRequest',
  'emailMeNewOrdersSince',
  'suspendedWhileClosed',
];

export function reservedSettingsKeys(settings: unknown): string[] {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return [];
  return SERVER_OWNED_SETTINGS_KEYS.filter(k => k in (settings as Record<string, unknown>));
}

/** A copy of client-supplied settings without the reserved keys. */
export function stripServerOwnedSettings<T extends Record<string, unknown>>(settings: T): T {
  const out: Record<string, unknown> = { ...settings };
  for (const k of SERVER_OWNED_SETTINGS_KEYS) delete out[k];
  return out as T;
}

/**
 * The key patch of a settings save: the client's keys without the reserved ones, plus the moment `emailMeNewOrders` goes
 * from off (or never set) to on. A save that repeats "on" keeps the first moment.
 */
export function clientSettingsPatch(
  stored: unknown,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const patch: Record<string, unknown> = stripServerOwnedSettings(incoming);
  const wasOn = (stored as Record<string, unknown> | null | undefined)?.emailMeNewOrders === true;
  if (patch.emailMeNewOrders === true && !wasOn)
    patch.emailMeNewOrdersSince = new Date().toISOString();
  return patch;
}

/**
 * The settings to store: the client's keys (reserved ones dropped) over the existing ones, with the
 * SERVER's reserved values restored, so an update can neither add nor change nor erase them.
 */
export function mergeClientSettings(
  existing: Record<string, unknown> | null | undefined,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const base = existing ?? {};
  const merged: Record<string, unknown> = { ...base, ...stripServerOwnedSettings(incoming) };
  for (const k of SERVER_OWNED_SETTINGS_KEYS) {
    if (k in base) merged[k] = base[k];
    else delete merged[k];
  }
  return merged;
}
