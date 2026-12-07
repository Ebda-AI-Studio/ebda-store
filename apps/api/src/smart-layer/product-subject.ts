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
  variant: { id: string; title: string; price: string | null } | null;
  variantCount: number;
};
type Rec = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** Only a plain https (or same-site) address is ever offered as a photo. */
export const safePhoto = (u: unknown): string | null => {
  const s = str(u);
  return s && (s.startsWith('https://') || (s.startsWith('/') && !s.startsWith('//'))) ? s : null;
};

export function subjectOf(p: Rec, variantId?: string | null): ProductSubject {
  const images = Array.isArray(p.images) ? (p.images as Rec[]) : [];
  const variants = Array.isArray(p.variants) ? (p.variants as Rec[]) : [];
  const v = variantId ? variants.find(x => x.id === variantId) : undefined;
  return {
    kind: 'product',
    id: String(p.id),
    name: str(p.name) ?? str(p.nameAr) ?? '',
    nameAr: str(p.nameAr),
    photo: safePhoto(images[0]?.url) ?? safePhoto(v?.imageUrl),
    price: moneyText(num(p.price)),
    variant: v
      ? {
          id: String(v.id),
          title: str(v.title) ?? '',
          price: moneyText(num(v.price) ?? num(p.price)),
        }
      : null,
    variantCount: num(p.variantCount) ?? variants.length,
  };
}

export const SUBJECT_ROW_LABEL = { ar: 'المنتج', en: 'Product' } as const;
export const subjectRow = (s: ProductSubject) => ({
  label: { ...SUBJECT_ROW_LABEL },
  before: null,
  after: s,
});
export const isSubject = (v: unknown): v is ProductSubject =>
  !!v &&
  typeof v === 'object' &&
  (v as Rec).kind === 'product' &&
  typeof (v as Rec).id === 'string';
