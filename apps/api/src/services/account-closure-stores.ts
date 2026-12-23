import { BRAND, STORE_DELETION_HOLD_NOTE } from '@ebda/shared';
import { storeDeletionHeld } from '../config/store-deletion-hold';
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
  /** We suspended it: its owner cannot delete it without our approval (store-suspender.ts). */
  heldByPlatform: boolean;
  deletionRequest: DeletionRequest | null;
}

type Standing =
  | 'billed'
  | 'scheduled'
  | 'held'
  | 'due'
  | 'suspended'
  | 'awaiting'
  | 'running'
  | 'open'
  | 'unreadable';

/** While deletions are on hold a request is only recorded: there is no date to wait for. */
const RECORDED: { en: Line; ar: Line } = {
  en: n => `Your request to delete "${n}" is recorded, and nothing has been deleted.`,
  ar: n => `طلبك بمسح «${n}» اتسجّل، ومفيش حاجة اتمسحت.`,
};

function standingOf(store: OwnedStore, billed: ReadonlySet<string>, now: number): Standing {
  if (store.name === null) return 'unreadable';
  const req = store.deletionRequest;
  if (req?.state === 'executing') return 'running';
  // Before `billed`: only we can move this store on.
  if (store.heldByPlatform) return req?.state === 'pending' ? 'awaiting' : 'suspended';
  if (req?.state === 'pending') {
    if (req.lastBlock) return 'held';
    // A date that has passed (or cannot be read) is never shown as a date to wait for.
    return Date.parse(req.executeAfter) > now ? 'scheduled' : 'due';
  }
  return billed.has(store.id) ? 'billed' : 'open';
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
  due: {
    en: n => `The deletion of "${n}" is due and has not finished yet: check again later.`,
    ar: n => `ميعاد مسح «${n}» جه ولسه ما خلصش: ارجع بص عليه بعد شوية.`,
  },
  suspended: {
    en: n =>
      `"${n}" was suspended by Ebda Store. Our team has to approve the deletion first. You can reach us at ${BRAND.supportEmail}.`,
    ar: n =>
      `«${n}» موقوف من ابدأ ستور. فريقنا لازم يوافق على المسح الأول، وتقدر تكلمنا على ${BRAND.supportEmail}.`,
  },
  awaiting: {
    en: n =>
      `The deletion of "${n}" is waiting for our team to approve it, because Ebda Store suspended this store: you can reach us at ${BRAND.supportEmail}.`,
    ar: n =>
      `مسح «${n}» مستني موافقة فريقنا، لأن المتجر ده موقوف من ابدأ ستور: تقدر تكلمنا على ${BRAND.supportEmail}.`,
  },
  running: {
    en: n => `"${n}" is being deleted now.`,
    ar: n => `«${n}» بيتمسح دلوقتي.`,
  },
  unreadable: {
    en: () => 'One of your stores could not be opened: contact Ebda Store support to finish it.',
    ar: () => 'فيه متجر عندك مقدرناش نفتحه: كلّم دعم ابدأ ستور عشان نخلّصه معاك.',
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
  const held = storeDeletionHeld();
  const dated = (standing: Standing) => standing === 'scheduled' || standing === 'due';
  const lines = (lang: 'en' | 'ar') =>
    rows
      .map(r =>
        (held && dated(r.standing) ? RECORDED : LINE[r.standing])[lang](r.store.name ?? '', r.date)
      )
      .join(' ');
  const several = stores.length > 1;
  const messageEn = [
    'Your account was not closed and nothing was deleted, because you still own a store.',
    lines('en'),
    ...(several ? ['Delete your oldest store last.'] : []),
    held
      ? STORE_DELETION_HOLD_NOTE.en
      : 'A store is deleted no sooner than 14 days after you ask, and you can cancel until the deletion starts. Once no store is left, come back here and close your account.',
  ].join(' ');
  const messageAr = [
    'حسابك متقفلش ومفيش حاجة اتمسحت، لأنك لسه مالك متجر.',
    lines('ar'),
    ...(several ? ['امسح أقدم متجر عندك في الآخر.'] : []),
    held
      ? STORE_DELETION_HOLD_NOTE.ar
      : 'المتجر مش بيتمسح قبل 14 يوم من طلبك، وتقدر تلغي لحد ما المسح يبدأ. وأول ما متاجرك كلها تتمسح، ارجع هنا واقفل حسابك.',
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
        ...(r.standing === 'scheduled' && !held ? { deletedOn: r.date } : {}),
      })),
    }
  );
}
