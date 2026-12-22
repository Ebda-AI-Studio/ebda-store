import { withStore, withUser } from '@ebda/database';
import { AppError } from '../middleware/error-handler';
import { auditLog } from '../middleware/security';
import { inngest } from '../lib/inngest/client';
import { storeWritesToDo } from '../lib/repo-factory';
import { ownerStores } from '../lib/store-create-do';
import { StoreService, evictDeletedStoreCaches } from './store.service';
import { BRAND } from '@ebda/shared';
import { isBilledSubscription } from './account-closure-guard';
import { sendAlert } from './alerts.service';
import { PLATFORM_SUSPENSION_HOLDS_DELETION, suspendedByPlatform } from './platform-suspension';
import { EmailService } from './email.service';
import { sortOwnerStores } from './billing/billing-parent';
import { moneyInFlight } from './store-closure.service';
import { cfBindings } from '../cf/bindings';
import { getAccountState } from '../lib/identity-client';
import { erasureEnabled } from '../cf/erasure';
import type { ErasureEnv } from '../cf/erasure';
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
        await writeMarker({ ...stored, state: 'complete', at: new Date().toISOString() });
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
        tx.storeSubscription.findUnique({
          where: { storeId },
          select: { status: true, planCode: true },
        })
      );
      return isBilledSubscription(sub);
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
    suspendedByPlatform,
    async alertOps({ storeId, requestId }) {
      await sendAlert({
        level: 'p1',
        scope: 'store',
        store: { id: storeId, name: storeId },
        source: 'store.deletion.suspended',
        title: 'The owner of a suspended store asked to delete it',
        body: `Store ${storeId}, request ${requestId}. ${
          PLATFORM_SUSPENSION_HOLDS_DELETION
            ? 'Nothing is deleted until a super admin releases it in the store settings. Decide whether the records are still needed.'
            : 'It is deleted when the 14 days end, unless a super admin cancels it in the store settings.'
        }`,
        throttleBy: requestId,
      }).catch(() => undefined);
    },
    async ownerEmail(userId) {
      return (await getAccountState(userId))?.email || null;
    },
    async audit(entry) {
      await auditLog({
        action: entry.action,
        userId: entry.userId,
        // the store row is gone when the delete audit is written: no FK to point at, the id travels in resourceId
        storeId: entry.storeGone ? undefined : entry.storeId,
        resourceType: 'store',
        resourceId: entry.storeId,
        details: entry.details,
      } as Parameters<typeof auditLog>[0]);
    },
    async emit(name, data, opts) {
      await inngest.send(opts?.id ? { id: opts.id, name, data } : { name, data });
    },
    async notifyOwner(kind, info) {
      if (!info.to) return;
      const when = info.executeAfter ? info.executeAfter.slice(0, 10) : '';
      const copy = {
        scheduled: {
          subject: `Ebda Store: ${info.storeName} will be deleted on ${when}`,
          en: `You asked to delete ${info.storeName} (${info.slug}). It will be deleted on ${when}. Until then you can cancel from Settings > Danger zone.`,
          ar: `طلبت حذف متجر ${info.storeName} (${info.slug}). هيتحذف يوم ${when}. لحد وقتها تقدر تلغي الطلب من الإعدادات، منطقة الخطر.`,
        },
        held: {
          subject: `Ebda Store: we received your request to delete ${info.storeName}`,
          en: `You asked to delete ${info.storeName} (${info.slug}). Ebda Store suspended this store, so our team has to approve the deletion first and nothing is deleted until then. Write to ${BRAND.supportEmail} if you want to talk to us about it.`,
          ar: `طلبت حذف متجر ${info.storeName} (${info.slug}). المتجر ده موقوف من Ebda Store، فلازم فريقنا يوافق على الحذف الأول، ومفيش حاجة هتتمسح لحد وقتها. لو عايز تتكلم معانا اكتبلنا على ${BRAND.supportEmail}.`,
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
