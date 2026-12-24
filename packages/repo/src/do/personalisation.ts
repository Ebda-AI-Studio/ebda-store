// A product can ask for the buyer's own text (row 3837). Every order the engine writes is checked here, so no door
// (checkout, WhatsApp chat, a merchant's manual order, the assistant, a box) can leave a required text out.
import {
  activePersonalisation,
  cleanNote,
  stripNote,
} from '../../../shared/src/commerce/personalisation';
import { MoneyError, type SyncSql } from './sync-sql';

interface PersonalisedLine {
  productId: string;
  note?: string | null;
  /** a box's piece: there is no field to write its text in */
  inBox?: boolean;
}

/** The text each line keeps (null when the product takes none); refuses a required one that is missing or one too long. */
export function resolvePersonalisation(
  db: SyncSql,
  storeId: string,
  lines: PersonalisedLine[],
  // only where the text is typed now: a cart line saved before the merchant shortened the field is not refused
  { enforceLength = false }: { enforceLength?: boolean } = {}
): Array<string | null> {
  const missing: Array<Record<string, unknown>> = [];
  const notes = lines.map(line => {
    const p = db.all(
      'SELECT name, name_ar, personalisation FROM products WHERE id = ? AND store_id = ?',
      [line.productId, storeId]
    )[0];
    const cfg = activePersonalisation(
      typeof p?.personalisation === 'string' ? JSON.parse(p.personalisation) : null
    );
    if (!cfg) return null;
    const text = stripNote(line.note);
    if (!text) {
      if (cfg.required)
        missing.push({
          productId: line.productId,
          name: p!.name,
          nameAr: p!.name_ar ?? null,
          label: cfg.label,
          labelAr: cfg.labelAr,
          ...(line.inBox ? { inBox: true } : {}),
        });
      return null;
    }
    if (enforceLength && text.length > cfg.maxLength)
      throw new MoneyError(
        'PERSONALISATION_TOO_LONG',
        `The personalisation for “${p!.name as string}” is too long`,
        400,
        {
          productId: line.productId,
          messageEn: `The personalisation for “${p!.name as string}” is too long. The limit is ${cfg.maxLength} characters.`,
          messageAr: `التخصيص بتاع «${(p!.name_ar ?? p!.name) as string}» طويل. أقصى عدد حروف: ${cfg.maxLength}.`,
        }
      );
    return cleanNote(text);
  });
  if (missing.length > 0) {
    const names = missing.map(m => m.name as string).join(', ');
    const namesAr = missing.map(m => `«${(m.nameAr ?? m.name) as string}»`).join('، ');
    const boxed = missing.some(m => m.inBox);
    const messageEn = boxed
      ? `The personalisation for ${names} cannot be added inside a bundle. Order from the product page.`
      : `${names} needs your personalisation. The order cannot be placed without it.`;
    const messageAr = boxed
      ? `التخصيص بتاع ${namesAr} مش بيتكتب جوه باقة. اطلب من صفحة المنتج.`
      : `لازم تكتب التخصيص لـ ${namesAr}. الطلب مش هيتسجل من غيره.`;
    throw new MoneyError('PERSONALISATION_REQUIRED', messageEn, 400, {
      productIds: missing.map(m => m.productId as string),
      products: missing,
      messageEn,
      messageAr,
    });
  }
  return notes;
}
