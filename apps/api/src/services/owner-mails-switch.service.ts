import { z } from 'zod/v3';
import { OWNER_MAILS_SETTING_KEY, type OwnerMailsSwitch } from '@ebda/shared';
import { parseInput } from '../lib/parse-input';
import { requirePlatformDb } from '../lib/platform-db';
import { withPlatformUser } from '../lib/platform-scope';
import { auditLog } from '../middleware/security';

/**
 * The platform switch for the setup, trial and first-order mails of ALL shops (Ruling LIFE-2): one `system_settings` row, changed
 * on the super admin's platform settings page, no deploy. Payment, order and account mails never ask it.
 *
 * NEVER-stale: read uncached, right before a mail of the series goes out. No row = on. A read that fails or a row that does not
 * parse THROWS; it is never taken for "on".
 */
const switchSchema = z.object({ enabled: z.boolean() }).strict();

export async function getOwnerMailsSwitch(): Promise<OwnerMailsSwitch> {
  const row = await (
    await requirePlatformDb()
  ).systemSetting.findUnique({
    where: { key: OWNER_MAILS_SETTING_KEY },
    select: { value: true },
  });
  return row ? switchSchema.parse(row.value) : { enabled: true };
}

/** Super-admin write (the route is the gate), in the audit log with the value before and after. */
export async function updateOwnerMailsSwitch(
  input: unknown,
  actor: { userId: string; ip?: string; userAgent?: string }
): Promise<OwnerMailsSwitch> {
  const next = parseInput(switchSchema, input);
  return withPlatformUser(actor.userId, async () => {
    // A row that does not parse must stay repairable: `from` is null then.
    const before = await getOwnerMailsSwitch().catch(() => null);
    await (
      await requirePlatformDb()
    ).systemSetting.upsert({
      where: { key: OWNER_MAILS_SETTING_KEY },
      create: { key: OWNER_MAILS_SETTING_KEY, value: next, category: 'email', isPublic: false },
      update: { value: next },
    });
    await auditLog({
      action: 'owner_mails.updated',
      userId: actor.userId,
      resourceType: 'system_setting',
      resourceId: OWNER_MAILS_SETTING_KEY,
      details: { from: before, to: next },
      ip: actor.ip,
      userAgent: actor.userAgent,
    });
    return next;
  });
}
