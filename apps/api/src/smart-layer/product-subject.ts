/**
 * WHICH product a card is about, shown the same way everywhere (preview card, confirm card, the "recent changes" list): name, photo when there is one,
 * the price it has now and the variant. It travels as ONE preview row whose `after` is this object (the engine's card carries rows only), so a merchant who
 * said "the plain ring" sees exactly which product the assistant found before anything is applied. The photo is the stored address (never a signed one: a
 * link that changes would change the preview's hash and every Apply would come back "stale").
 */
import { moneyText } from './money';

export type ProductSubject = {
  kind: 'product';
  id: string;
  name: string;
  nameAr: string | null;
  photo: string | null;
  /** The price now, in words ("650 EGP"). */
  price: string | null;
  /** What tells it apart from another one with the same name (target-identity.ts). */
  mark?: { ar: string; en: string };
  variant: {
    id: string;
    title: string;
    mark?: { ar: string; en: string };
    price: string | null;
  } | null;
  variantCount: number;
};
type Rec = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Only a plain https (or same-site) address is ever offered as a photo. */
const safePhoto = (u: unknown): string | null => {
  const s = str(u);
  return s && (s.startsWith('https://') || (s.startsWith('/') && !s.startsWith('//'))) ? s : null;
};

/** The price on that row, in words: of the option when there is one. The price itself is read in ONE place, `subjectOf`. */
const said = new WeakMap<ProductSubject, string | null>();
export const priceWords = (s: ProductSubject): string | null => said.get(s) ?? null;

export function subjectOf(p: Rec, variantId?: string | null): ProductSubject {
  const images = Array.isArray(p.images) ? (p.images as Rec[]) : [];
  const variants = Array.isArray(p.variants) ? (p.variants as Rec[]) : [];
  const v = variantId ? variants.find(x => x.id === variantId) : undefined;
  const priceNow = moneyText(num(p.price));
  const optionPrice = v ? moneyText(num(v.price) ?? num(p.price)) : null;
  const subject: ProductSubject = {
    kind: 'product',
    id: String(p.id),
    name: str(p.name) ?? str(p.nameAr) ?? '',
    nameAr: str(p.nameAr),
    photo: safePhoto(images[0]?.url) ?? safePhoto(v?.imageUrl),
    price: priceNow,
    variant: v
      ? {
          id: String(v.id),
          title: str(v.title) ?? '',
          price: optionPrice,
        }
      : null,
    variantCount: num(p.variantCount) ?? variants.length,
  };
  said.set(subject, v ? optionPrice : priceNow);
  return subject;
}

const SUBJECT_ROW_LABEL = { ar: 'المنتج', en: 'Product' } as const;
export const subjectRow = (s: ProductSubject) => ({
  label: { ...SUBJECT_ROW_LABEL },
  before: null,
  after: s,
});
