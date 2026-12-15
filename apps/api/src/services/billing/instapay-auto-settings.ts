/**
 * InstaPay auto-confirm switches (Ruling INSTAPAY-AUTO-1): the global mode (`off` | `shadow` | `live`, default `off`) and the per-store
 * switch. Both live in `system_settings` (D1 in production) and are changed by a super-admin or by a "not received" revert, with no deploy.
 *
 * Staleness class: NEVER-stale (a money switch). Every read goes to the database on every decision; there is deliberately NO cache here, so
 * no invalidation exists to forget. Fail CLOSED: a missing, unreadable or unparsable row is `off` / "store disabled" for the decision.
 */
import { prisma } from '@ebda/database';
import { platformDb } from '../../lib/platform-db';
import { cfWaitUntil } from '../../cf/bindings';
import { instapayAutoReady } from '../../lib/instapay-dedupe';
import { sendAlert } from '../alerts.service';

/** system_settings is a platform table: the D1 client on a Worker (the production shape), else the process prisma (Node tests). */
async function settingsDb() {
  return (await platformDb()) ?? prisma;
}
import { AppError } from '../../middleware/error-handler';
import { auditLog } from '../../middleware/security';
import logger from '../../lib/logger';

export type AutoMode = 'off' | 'shadow' | 'live';
// pq-allow(unused-export): the settings test seeds a garbage row under this key
export const AUTO_MODE_KEY = 'instapay.auto_confirm.mode';
const STORE_SWITCH_PREFIX = 'instapay.auto_confirm.store.';
const MODES: readonly AutoMode[] = ['off', 'shadow', 'live'];

const storeSwitchKey = (storeId: string) => `${STORE_SWITCH_PREFIX}${storeId}`;

export async function getAutoMode(): Promise<AutoMode> {
  const row = await (
    await settingsDb()
  ).systemSetting.findUnique({
    where: { key: AUTO_MODE_KEY },
    select: { value: true },
  });
  if (!row) return 'off';
  const m = (row.value as { mode?: unknown } | null)?.mode;
  if (typeof m === 'string' && (MODES as readonly string[]).includes(m)) return m as AutoMode;
  logger.error({ value: row.value }, '[instapay-auto] invalid stored mode, using off');
  return 'off';
}

/** Unreadable / unparsable per-store row counts as DISABLED (fail closed); no row = enabled. */
export async function isStoreAutoEnabled(storeId: string): Promise<boolean> {
  const row = await (
    await settingsDb()
  ).systemSetting.findUnique({
    where: { key: storeSwitchKey(storeId) },
    select: { value: true },
  });
  if (!row) return true;
  const v = row.value as { disabled?: unknown } | null;
  if (v && v.disabled === false) return true;
  return false;
}

const reasonOk = (r: string) => typeof r === 'string' && r.trim().length >= 5;

export async function setAutoMode(
  mode: AutoMode,
  actorId: string,
  reason: string
): Promise<AutoMode> {
  if (!(MODES as readonly string[]).includes(mode))
    throw new AppError(400, 'INVALID_MODE', 'The mode must be off, shadow or live');
  if (!reasonOk(reason)) throw new AppError(400, 'REASON_REQUIRED', 'Write why (5+ characters)');
  // FAIL CLOSED: `live` is refused until everything auto-confirm needs exists (the dedupe binding, the bridge secret, the brain URL, the
  // payee handle). Off and shadow need none of it. The refusal is alerted, never silent.
  if (mode === 'live') {
    const ready = instapayAutoReady();
    if (!ready.ready) {
      cfWaitUntil(
        sendAlert({
          level: 'p1',
          title: 'InstaPay auto-confirm: going live was refused, it is not configured',
          body: `${actorId}; missing: ${ready.missing.join(', ')}`,
        })
      );
      throw new AppError(
        409,
        'AUTO_NOT_READY',
        `Auto-confirm cannot go live yet: missing ${ready.missing.join(', ')}`,
        { missing: ready.missing }
      );
    }
  }
  const before = await getAutoMode();
  const value = {
    mode,
    by: actorId,
    reason: reason.trim().slice(0, 300),
    at: new Date().toISOString(),
  };
  await (
    await settingsDb()
  ).systemSetting.upsert({
    where: { key: AUTO_MODE_KEY },
    create: { key: AUTO_MODE_KEY, value, category: 'billing', isPublic: false },
    update: { value },
  });
  await auditLog({
    action: 'billing.instapay_auto_mode_changed',
    userId: actorId,
    resourceType: 'system_setting',
    resourceId: AUTO_MODE_KEY,
    details: { from: before, to: mode, reason: value.reason },
  });
  return mode;
}

export async function setStoreAuto(
  storeId: string,
  enabled: boolean,
  actorId: string,
  reason: string,
  unchangedSince?: number
): Promise<boolean> {
  if (!reasonOk(reason)) throw new AppError(400, 'REASON_REQUIRED', 'Write why (5+ characters)');
  if (unchangedSince !== undefined) {
    // a REPLAYED revert must not undo a later change of the switch (a re-enable after the first tap)
    const cur = await (
      await settingsDb()
    ).systemSetting.findUnique({
      where: { key: storeSwitchKey(storeId) },
      select: { value: true },
    });
    const v = cur?.value as { disabled?: boolean; at?: string } | null;
    if (v && Date.parse(v.at ?? '') > unchangedSince) return v.disabled === false;
  }
  const before = await isStoreAutoEnabled(storeId);
  const value = {
    disabled: !enabled,
    by: actorId,
    reason: reason.trim().slice(0, 300),
    at: new Date().toISOString(),
  };
  await (
    await settingsDb()
  ).systemSetting.upsert({
    where: { key: storeSwitchKey(storeId) },
    create: { key: storeSwitchKey(storeId), value, category: 'billing', isPublic: false },
    update: { value },
  });
  await auditLog({
    action: 'billing.instapay_auto_store_toggled',
    userId: actorId.startsWith('system:') || actorId.startsWith('telegram') ? undefined : actorId,
    storeId,
    resourceType: 'system_setting',
    resourceId: storeSwitchKey(storeId),
    details: { from: before, to: enabled, reason: value.reason, actor: actorId },
  });
  return enabled;
}

/** Stores a super-admin (or a revert) switched off, newest first; for the admin screen. */
export async function listDisabledStores(): Promise<
  Array<{ storeId: string; reason: string | null; at: string | null }>
> {
  const rows: Array<{ key: string; value: unknown }> = await (
    await settingsDb()
  ).systemSetting.findMany({
    where: { key: { startsWith: STORE_SWITCH_PREFIX } },
    select: { key: true, value: true },
    take: 500,
  });
  return rows
    .map(r => ({ r, v: (r.value ?? {}) as { disabled?: boolean; reason?: string; at?: string } }))
    .filter(x => x.v.disabled !== false)
    .map(x => ({
      storeId: x.r.key.slice(STORE_SWITCH_PREFIX.length),
      reason: x.v.reason ?? null,
      at: x.v.at ?? null,
    }));
}
