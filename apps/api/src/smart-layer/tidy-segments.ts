/**
 * A reply must never END on a lead-in with nothing after it ("اضغط هنا:."). The engine drops a citation it cannot resolve (a help article that
 * was not retrieved this turn, a capability that is not live) and leaves the words around it, so "see here: [[help:x]]." becomes "see here: ." (live
 * QA 2026-12-01). The vendored engine renders the reply, so the fix is on the segments it returns: adjacent text is merged, and a FINAL text segment
 * that ends in a colon (plus stray punctuation) loses that last clause. A colon followed by a link or a card is left alone: that one is not dangling.
 */
type Seg = { kind: string; text?: string } & Record<string, unknown>;

const TRAILING_LEAD_IN = /(?:^|(?<=[.!?؟۔\n]))[^.!?؟۔\n]*[:：]\s*[.,،!?؟۔]*\s*$/u;

export function tidyDanglingLeadIn<T extends Seg>(segments: T[]): T[] {
  const out: T[] = [];
  for (const s of segments) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === 'text' && s.kind === 'text')
      out[out.length - 1] = { ...prev, text: `${prev.text ?? ''}${s.text ?? ''}` };
    else out.push(s);
  }
  const last = out[out.length - 1];
  if (last && last.kind === 'text' && typeof last.text === 'string') {
    const cut = last.text.replace(TRAILING_LEAD_IN, '').trimEnd();
    if (cut !== last.text.trimEnd()) {
      if (cut) out[out.length - 1] = { ...last, text: cut };
      else out.pop();
    }
  }
  return out;
}

/**
 * The engine's claim rail replaces a sentence it cannot back (a figure no read returned) with a fixed pointer ("See the Plans page for the details.",
 * "See the Terms and Policies page ..."). On a question that is not about plans, prices or terms that pointer is unrelated to what was asked
 * (live 2026-12-07: an order total, a password refusal). It is NOT deleted, because the answer would then look complete with a figure missing: it is
 * replaced by one plain sentence that says a figure could not be confirmed. A question about our own plans, prices or terms keeps the pointer.
 */
const POINTERS: Array<{ sentence: string; lang: 'ar' | 'en' }> = [
  { sentence: 'شوف التفاصيل في صفحة الباقات.', lang: 'ar' },
  { sentence: 'شوف التفاصيل في صفحة الشروط والسياسات.', lang: 'ar' },
  { sentence: 'See the Plans page for the details.', lang: 'en' },
  { sentence: 'See the Terms and Policies page for the details.', lang: 'en' },
];
const UNCONFIRMED = {
  ar: 'مقدرتش أتأكد من رقم واحد، فشيلته من الرد.',
  en: 'I could not confirm one figure, so I left it out.',
} as const;

/** Arabic spelled one way (hamza, ya, ta marbuta, diacritics, tatweel folded) so "الأسعار" and "الاسعار" are the same word. */
const fold = (s: string): string =>
  s
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase();
const ABOUT_PLANS_OR_TERMS =
  /\b(plans?|pricing|prices?|costs?|per month|monthly|billing|subscri\w*|terms|polic\w*|refunds?|commission|fees?|pro|starter|enterprise|bekam|b2kam|ba2a|ba2at|baqa|baqat|upgrade|asa3ar|s3r|shurout|ea?shtrak)\b|باق[ةه]|اشتراك|اسعار|سعر|بكام|بكم|شهري|شروط|سياس|استرجاع|استرداد|فلوس|عمول[ةه]|رسوم|تكلف/i;

export function dropStrayPointer<T extends Seg>(segments: T[], question: string): T[] {
  if (ABOUT_PLANS_OR_TERMS.test(fold(question))) return segments;
  return segments.map(s => {
    if (s.kind !== 'text' || typeof s.text !== 'string') return s;
    let text = s.text;
    for (const p of POINTERS) text = text.split(p.sentence).join(UNCONFIRMED[p.lang]);
    return text === s.text ? s : { ...s, text };
  });
}
