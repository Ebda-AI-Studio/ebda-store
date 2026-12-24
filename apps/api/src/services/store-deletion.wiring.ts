import { BRAND } from '@ebda/shared';
import { withStore, withUser } from '@ebda/database';
import { storeDeletionHeld } from '../config/store-deletion-hold';
import { AppError } from '../middleware/error-handler';
import { auditLog, auditLogStrict } from '../middleware/security';
import { fixedAuditId } from '../lib/fixed-audit-id';
import { inngest } from '../lib/inngest/client';
import { storeWritesToDo } from '../lib/repo-factory';
import { ownerStores } from '../lib/store-create-do';
import { StoreService, evictDeletedStoreCaches } from './store.service';
import { BILLED_SUBSCRIPTION_STATUSES } from './account-closure-guard';
import { cancelledUntil } from './billing/cancelled-until';
import { EmailService } from './email.service';
import { sortOwnerStores } from './billing/billing-parent';
import { suspendedByPlatform } from './store-suspender';
import { moneyInFlight } from './store-closure.service';
import { cfBindings } from '../cf/bindings';
import { getAccountState } from '../lib/identity-client';
import { erasureEnabled } from '../cf/erasure';
import type { ErasureEnv } from '../cf/erasure';
import { storeDeletionRecorded } from '../lib/definer';
import { requirePlatformDb } from '../lib/platform-db';
import { anonymiseDeletedStore } from '../lib/store-delete-post-commit';
import { storeErasureDeps } from '../lib/store-erasure-deps';
import type { DeletionDeps, DeletionRequest, ErasureMarker } from './store-deletion.service';

/** Production wiring of the owner store-deletion policy (store-deletion.service.ts): kept apart so the policy is unit-tested without a database. */
const markerKey = (storeId: string) => `store.deletion.erasure.${storeId}`;

/** The durable erasure marker lives in the platform D1 `system_settings` (a platform table that survives the store's delete). */
async function writeMarker(marker: ErasureMarker): Promise<void> {
  const db = await requirePlatformDb();
  await db.systemSetting.upsert({
    where: { key: markerKey(marker.storeId) },
    create: {
      key: markerKey(marker.storeId),
      value: marker,
      category: 'store-deletion',
      isPublic: false,
    },
    update: { value: marker },
  });
}
async function readMarker(storeId: string): Promise<ErasureMarker | null> {
  const db = await requirePlatformDb();
  const row = await db.systemSetting.findUnique({
    where: { key: markerKey(storeId) },
    select: { value: true },
  });
  return (row?.value as ErasureMarker | undefined) ?? null;
}

export function productionDeletionDeps(): DeletionDeps {
  return {
    now: () => Date.now(),
    erasure: {
      async begin(info) {
        // BEFORE the delete: where the store lives decides which erasure steps apply, and it cannot be read once the store is gone.
        const row = await StoreService.getById(info.storeId).catch(() => null);
        await writeMarker({
          ...info,
          domain: (row as { domain?: string | null } | null)?.domain ?? null,
          wasOnDo: await storeWritesToDo(info.storeId),
          state: 'pending',
          at: new Date().toISOString(),
        });
      },
      read: readMarker,
      async deleteCommitted(storeId) {
        const db = await requirePlatformDb();
        const row = await db.store.findUnique({
          where: { id: storeId },
          select: { deletedAt: true },
        });
        return !row || row.deletedAt != null;
      },
      async resume(marker) {
        // The same idempotent steps StoreService.delete runs after its commit; a failed step throws (the job retries).
        await anonymiseDeletedStore(
          marker.storeId,
          storeErasureDeps(marker.storeId, {
            ownerUserId: marker.requestedBy,
            wasOnDo: marker.wasOnDo,
            evict: id => evictDeletedStoreCaches(id, marker.slug, marker.domain ?? null),
          })
        );
      },
      async complete(marker) {
        const stored = (await readMarker(marker.storeId)) ?? marker;
        await writeMarker({
          ...stored,
          tail: marker.tail,
          state: 'complete',
          at: new Date().toISOString(),
        });
      },
      async noteTail(marker, tail) {
        const stored = (await readMarker(marker.storeId)) ?? marker;
        await writeMarker({ ...stored, tail });
      },
      async hasRecord(marker) {
        return storeDeletionRecorded(marker.storeId, marker.requestId);
      },
    },
    async loadStore(storeId) {
      let row;
      try {
        row = await StoreService.getById(storeId);
      } catch (e) {
        if (e instanceof AppError && e.statusCode === 404) return null;
        throw e;
      }
      const settings = (row.settings ?? {}) as Record<string, unknown>;
      return {
        id: row.id,
        name: row.name,
        slug: row.slug,
        ownerId: row.ownerId ?? null,
        heldByPlatform: await suspendedByPlatform(row),
        deletionRequest: (settings.deletionRequest as DeletionRequest | undefined) ?? null,
      };
    },
    saveRequest: (storeId, request) => StoreService.setDeletionRequest(storeId, request),
    transition: (storeId, from, to) => StoreService.compareAndSetDeletionRequest(storeId, from, to),
    async moneyInFlight(storeId) {
      // A store on its Durable Object keeps its money there and its check is atomic with the close (closeIfNoMoneyInFlight): it
      // runs at execution, inside StoreService.delete. Reading it here would need a close-and-reopen probe, so it is not done.
      if (await storeWritesToDo(storeId)) return null;
      const flight = await withStore(storeId, tx => moneyInFlight(tx, storeId));
      return { ...flight } as Record<string, number>;
    },
    async hasBilledSubscription(storeId) {
      const sub = await withStore(storeId, tx =>
        tx.storeSubscription.findUnique({ where: { storeId }, select: { status: true } })
      );
      return !!sub && (BILLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status);
    },
    async billedUntil(storeId) {
      return cancelledUntil(
        await withStore(storeId, tx =>
          tx.storeSubscription.findUnique({
            where: { storeId },
            select: {
              cancelAtPeriodEnd: true,
              status: true,
              trialEndsAt: true,
              currentPeriodEnd: true,
            },
          })
        )
      );
    },
    async isBillingParentWithSiblings(store) {
      if (!store.ownerId) return false;
      const ownerId = store.ownerId;
      const family = sortOwnerStores(
        await ownerStores(ownerId, () =>
          withUser(ownerId, tx =>
            tx.store.findMany({
              where: { ownerId, deletedAt: null },
              select: { id: true, createdAt: true },
            })
          )
        )
      );
      return family.length > 1 && family[0].id === store.id;
    },
    async deleteStore(storeId, actorUserId, requestId) {
      // The OWNER is the actor, not a super_admin (STORE-LIFECYCLE-1): the owner-request path skips the platform-operator step.
      await StoreService.delete(storeId, actorUserId, { ownerRequest: { requestId } });
    },
    async erasureBlocked(storeId) {
      // Ruling DEL-FLAG-1: only a Durable Object store needs the erasure step after its delete (a Postgres store's people are
      // removed by the delete's own cascade), and that step is gated by PDPL_CF_ERASURE_ENABLED like the account closure.
      if (!(await storeWritesToDo(storeId))) return false;
      const b = cfBindings() as ErasureEnv | undefined;
      return !erasureEnabled({
        PDPL_CF_ERASURE_ENABLED: b?.PDPL_CF_ERASURE_ENABLED ?? process.env.PDPL_CF_ERASURE_ENABLED,
      });
    },
    async ownerEmail(userId) {
      return (await getAccountState(userId))?.email || null;
    },
    async audit(entry) {
      // A record that is noted as done afterwards must not fail in silence. A failed Postgres write throws here and the repeat writes it;
      // a failed D1 write does not throw: the audit sink queues the same row (same id), else parks it in R2 and pages.
      await (entry.once ? auditLogStrict : auditLog)({
        action: entry.action,
        userId: entry.userId,
        // the store row is gone when the delete audit is written: no FK to point at, the id travels in resourceId
        storeId: entry.storeGone ? undefined : entry.storeId,
        resourceType: 'store',
        resourceId: entry.storeId,
        details: entry.details,
        ...(entry.once ? { id: fixedAuditId(entry.action, entry.once.key) } : {}),
        ...(entry.once?.at ? { createdAt: Date.parse(entry.once.at) } : {}),
      } as Parameters<typeof auditLog>[0]);
    },
    async emit(name, data, opts) {
      await inngest.send(opts?.id ? { id: opts.id, name, data } : { name, data });
    },
    async notifyOwner(kind, info) {
      if (!info.to) return;
      const when = info.executeAfter ? info.executeAfter.slice(0, 10) : '';
      const copy = {
        // LEGAL-STOP-1223: while deletions are on hold the request is only recorded, so no date is given.
        scheduled: storeDeletionHeld()
          ? {
              subject: `Ebda Store: your request to delete ${info.storeName} is recorded`,
              en: `Your request to delete ${info.storeName} (${info.slug}) is recorded. Shop deletion is on hold for now and nothing has been deleted. You can cancel any time from Settings, under “Your data and your store”. If we have suspended the store, write to ${BRAND.supportEmail} to cancel.`,
              ar: `طلبك بحذف متجر ${info.storeName} (${info.slug}) اتسجّل. حذف المتاجر متوقف دلوقتي ومفيش حاجة اتمسحت. تقدر تلغي الطلب في أي وقت من الإعدادات، في «بياناتك ومتجرك». ولو احنا وقّفنا المتجر، ابعت على ${BRAND.supportEmail} عشان نلغي الطلب.`,
            }
          : {
              subject: `Ebda Store: ${info.storeName} will be deleted on ${when}`,
              en: `You asked to delete ${info.storeName} (${info.slug}). It will be deleted on ${when}. Until then you can cancel from Settings, under “Your data and your store”. If we have suspended the store, write to ${BRAND.supportEmail} to cancel.`,
              ar: `طلبت حذف متجر ${info.storeName} (${info.slug}). هيتحذف يوم ${when}. لحد وقتها تقدر تلغي الطلب من الإعدادات، في «بياناتك ومتجرك». ولو احنا وقّفنا المتجر، ابعت على ${BRAND.supportEmail} عشان نلغي الطلب.`,
            },
        // Ruling ACCOUNT-CLOSE-2: we suspended the store, so the request waits for our approval and carries no date.
        held: {
          subject: `Ebda Store: we received your request to delete ${info.storeName}`,
          en: `You asked to delete ${info.storeName} (${info.slug}). Ebda Store suspended this store, so our team has to approve the deletion first and nothing is deleted until then. Write to ${BRAND.supportEmail} if you want to talk to us about it.`,
          ar: `طلبت حذف متجر ${info.storeName} (${info.slug}). المتجر ده موقوف من ${BRAND.product.nameAr}، فلازم فريقنا يوافق على الحذف الأول، ومفيش حاجة هتتمسح لحد وقتها. لو عايز تتكلم معانا اكتبلنا على ${BRAND.supportEmail}.`,
        },
        cancelled: {
          subject: `Ebda Store: deletion of ${info.storeName} cancelled`,
          en: `The scheduled deletion of ${info.storeName} (${info.slug}) was cancelled. Nothing was deleted.`,
          ar: `اتلغى طلب حذف متجر ${info.storeName} (${info.slug}). مفيش حاجة اتمسحت.`,
        },
        voided: {
          subject: `Ebda Store: deletion of ${info.storeName} cancelled`,
          en: `The scheduled deletion of ${info.storeName} (${info.slug}) was cancelled because the store changed owner. Nothing was deleted.`,
          ar: `اتلغى طلب حذف متجر ${info.storeName} (${info.slug}) لأن ملكية المتجر اتغيّرت. مفيش حاجة اتمسحت.`,
        },
        exported: {
          subject: `Ebda Store: data export of ${info.storeName}`,
          en: `A full data export of ${info.storeName} (${info.slug}), including customer details, was just downloaded from your account. If this was not you, change your password and contact support now.`,
          ar: `اتنزّل دلوقتي تصدير كامل لبيانات متجر ${info.storeName} (${info.slug}) من حسابك، وفيه بيانات العملاء. لو مش انت، غيّر كلمة السر وكلّم الدعم فورًا.`,
        },
        executed: {
          subject: `Ebda Store: ${info.storeName} was deleted`,
          en: `${info.storeName} (${info.slug}) was deleted as you requested.`,
          ar: `متجر ${info.storeName} (${info.slug}) اتحذف زي ما طلبت.`,
        },
      }[kind];
      await EmailService.sendPlatformRaw({
        to: info.to,
        subject: copy.subject,
        html: `<p>${escapeHtml(copy.en)}</p><p dir="rtl">${escapeHtml(copy.ar)}</p>`,
        text: `${copy.en}\n\n${copy.ar}`,
      });
    },
  };
}

function escapeHtml(s: string): string {
  return s.replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
  );
}
