import { BRAND } from '@ebda/shared';
import { AppError } from '../middleware/error-handler';
import type { DeletionRequest } from './store-deletion.service';

/**
 * The refusal an owner gets while they still own a store (Ruling ACCOUNT-CLOSE-2): it names every store, says where each one
 * stands, and gives the way on: delete the store (its own confirm steps and 14 days), then close the account. The admin app
 * shows `details.messageAr` / `details.messageEn` as is, so the whole answer is in these two sentences.
 */
export interface OwnedStore {
  id: string;
  /** Null when the store's own record cannot be found: only support can finish that one. */
  name: string | null;
  /** The platform suspended it: a deletion request waits until a super admin releases it (store-deletion.service). */
  heldByPlatform: boolean;
  deletionRequest: DeletionRequest | null;
}

type Standing =
  | 'billed'
  | 'scheduled'
  | 'held'
  | 'suspended'
  | 'awaiting'
  | 'running'
  | 'open'
  | 'unreadable';

function standingOf(store: OwnedStore, billed: ReadonlySet<string>, now: number): Standing {
  if (store.name === null) return 'unreadable';
  const req = store.deletionRequest;
  if (req?.state === 'executing') return 'running';
  if (store.heldByPlatform && req?.state === 'pending') return 'awaiting';
  if (req?.state === 'pending')
    // A date that has passed (or cannot be read) is never shown as a date to wait for.
    return !req.lastBlock && Date.parse(req.executeAfter) > now ? 'scheduled' : 'held';
  if (billed.has(store.id)) return 'billed';
  return store.heldByPlatform ? 'suspended' : 'open';
}

type Line = (name: string, date: string) => string;
const LINE: Record<Standing, { en: Line; ar: Line }> = {
  open: {
    en: n => `"${n}" is still open: go to its Settings and press "Delete this store".`,
    ar: n => `«${n}» لسه مفتوح: ادخل على إعداداته ودوس «امسح المتجر ده».`,
  },
  billed: {
    en: n =>
      `"${n}" still has a running subscription: cancel it from the Billing page of your oldest store. You can delete "${n}" once the subscription ends.`,
    ar: n =>
      `«${n}» عليه اشتراك لسه شغال: الغيه من صفحة الفوترة بتاعة أقدم متجر عندك. وتقدر تمسح «${n}» أول ما الاشتراك يخلص.`,
  },
  scheduled: {
    en: (n, d) => `"${n}" will be deleted on ${d}.`,
    ar: (n, d) => `«${n}» هيتمسح يوم ${d}.`,
  },
  held: {
    en: n => `The deletion of "${n}" is on hold: its Settings page says why.`,
    ar: n => `مسح «${n}» متوقف دلوقتي: السبب مكتوب في صفحة إعداداته.`,
  },
  suspended: {
    en: n =>
      `"${n}" was suspended by Ebda Store: go to its Settings and press "Delete this store". Our team has to approve it first, you can reach us at ${BRAND.supportEmail}.`,
    ar: n =>
      `«${n}» موقوف من Ebda Store: ادخل على إعداداته ودوس «امسح المتجر ده». فريقنا لازم يوافق الأول، وتقدر تكلمنا على ${BRAND.supportEmail}.`,
  },
  awaiting: {
    en: n =>
      `The deletion of "${n}" is waiting for our team to approve it, because Ebda Store suspended this store: you can reach us at ${BRAND.supportEmail}.`,
    ar: n =>
      `مسح «${n}» مستني موافقة فريقنا، لأن المتجر ده موقوف من Ebda Store: تقدر تكلمنا على ${BRAND.supportEmail}.`,
  },
  running: {
    en: n => `"${n}" is being deleted now.`,
    ar: n => `«${n}» بيتمسح دلوقتي.`,
  },
  unreadable: {
    en: () => 'One of your stores could not be opened: contact Ebda Store support to finish it.',
    ar: () => 'فيه متجر عندك مقدرناش نفتحه: كلّم دعم Ebda Store عشان نخلّصه معاك.',
  },
};

export function ownerStillOwnsStores(
  stores: readonly OwnedStore[],
  billedIds: readonly string[],
  now: number
): AppError {
  const billed = new Set(billedIds);
  const rows = stores.map(s => ({
    store: s,
    standing: standingOf(s, billed, now),
    date: (s.deletionRequest?.executeAfter ?? '').slice(0, 10),
  }));
  const lines = (lang: 'en' | 'ar') =>
    rows.map(r => LINE[r.standing][lang](r.store.name ?? '', r.date)).join(' ');
  const several = stores.length > 1;
  const messageEn = [
    'Your account was not closed and nothing was deleted, because you still own a store.',
    lines('en'),
    ...(several ? ['Delete your oldest store last.'] : []),
    'A store is deleted 14 days after you ask, and you can cancel until then. Once no store is left, come back here and close your account.',
  ].join(' ');
  const messageAr = [
    'حسابك متقفلش ومفيش حاجة اتمسحت، لأنك لسه مالك متجر.',
    lines('ar'),
    ...(several ? ['امسح أقدم متجر عندك في الآخر.'] : []),
    'المتجر بيتمسح بعد 14 يوم من طلبك، وتقدر تلغي لحد وقتها. وأول ما متاجرك كلها تتمسح، ارجع هنا واقفل حسابك.',
  ].join(' ');
  return new AppError(
    409,
    billedIds.length > 0 ? 'OWNER_HAS_LIVE_BILLED_STORE' : 'OWNER_STILL_OWNS_STORES',
    messageEn,
    {
      messageEn,
      messageAr,
      stores: rows.map(r => ({
        id: r.store.id,
        name: r.store.name,
        standing: r.standing,
        ...(r.standing === 'scheduled' ? { deletedOn: r.date } : {}),
      })),
    }
  );
}
