/**
 * The words on the shopper's points page (register 3356). The server stores English descriptions and raw type keys
 * («earn_purchase», «refund-revoke:<id>»); the shopper reads them in the shop language. Unknown text is shown as it is.
 */
import { stripEarnBase } from '@ebda/shared';

type Lang = 'en' | 'ar';

const TIERS: Record<string, { en: string; ar: string }> = {
  bronze: { en: 'Bronze', ar: 'برونزي' },
  silver: { en: 'Silver', ar: 'فضي' },
  gold: { en: 'Gold', ar: 'ذهبي' },
  platinum: { en: 'Platinum', ar: 'بلاتيني' },
};

const TYPES: Record<string, { en: string; ar: string }> = {
  earn_purchase: { en: 'Earned on an order', ar: 'نقط من أوردر' },
  earn_signup: { en: 'Welcome bonus', ar: 'هدية الانضمام' },
  earn_review: { en: 'Earned for a review', ar: 'نقط على تقييم' },
  earn_birthday: { en: 'Birthday gift', ar: 'هدية عيد الميلاد' },
  redeem_discount: { en: 'Used for a discount', ar: 'استبدال بخصم' },
  expire: { en: 'Expired', ar: 'انتهت صلاحيتها' },
  adjust: { en: 'Adjustment', ar: 'تعديل' },
  earn_referral: { en: 'Earned for a referral', ar: 'نقط على دعوة صديق' },
  earn_manual: { en: 'Added by the store', ar: 'نقط من المتجر' },
  redeem_product: { en: 'Used for a free product', ar: 'استبدال بمنتج' },
  tier_changed: { en: 'Tier changed', ar: 'المستوى اتغيّر' },
};

export function tierLabel(tier: string, lang: Lang): string {
  const hit = TIERS[tier.toLowerCase()];
  if (hit) return hit[lang];
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export function typeLabel(type: string | undefined, lang: Lang): string {
  if (!type) return lang === 'ar' ? 'حركة' : 'Transaction';
  const hit = TYPES[type];
  return hit ? hit[lang] : type.replace(/_/g, ' ');
}

export function descriptionLabel(raw: string | undefined, lang: Lang): string {
  if (!raw) return '-';
  // the earn row carries the base its points were earned on (shared helper): bookkeeping, never shown
  const description = stripEarnBase(raw);
  if (lang !== 'ar')
    return /^refund-revoke:/.test(description) ? 'Points taken back for a refund' : description;
  const d = description;
  if (/^refund-revoke:/.test(d)) return 'اتسحبت النقط بسبب استرجاع أوردر';
  if (/^Welcome bonus/i.test(d)) return 'هدية الانضمام لبرنامج الولاء';
  let m = /^Points earned from order \(([\d.]+)x multiplier\)/.exec(d);
  if (m) return `نقط من أوردر (مضاعف ×${m[1]})`;
  m = /^Tier (\w+) → (\w+)/.exec(d);
  if (m) return `المستوى اتغيّر من ${tierLabel(m[1], 'ar')} إلى ${tierLabel(m[2], 'ar')}`;
  m = /^Redeemed (\d+) points for ([\d.,]+) EGP discount/.exec(d);
  if (m) return `استبدلت ${m[1]} نقطة بخصم ${m[2]} ج.م`;
  m = /^(\d+) points expired/.exec(d);
  if (m) return `${m[1]} نقطة انتهت صلاحيتها`;
  m = /^Happy Birthday! (\d+) bonus points/.exec(d);
  if (m) return `كل سنة وإنت طيب! ${m[1]} نقطة هدية`;
  return d;
}
