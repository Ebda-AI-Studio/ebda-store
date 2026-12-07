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
 * The engine's claim rail replaces a sentence it cannot back with a fixed pointer ("See the Plans page for the details.", "See the Terms and
 * Policies page ..."). On a question that is not about plans, prices or terms that sentence is unrelated, and it came FIRST in live answers
 * (2026-12-07: an order total, a password refusal). It is removed from the answer unless the merchant asked about plans, prices or terms, or it is
 * all the answer there is.
 */
const POINTER_SENTENCES = [
  'شوف التفاصيل في صفحة الباقات.',
  'شوف التفاصيل في صفحة الشروط والسياسات.',
  'See the Plans page for the details.',
  'See the Terms and Policies page for the details.',
];
const ABOUT_PLANS_OR_TERMS =
  /\b(plans?|pricing|prices?|billing|subscri\w*|terms|polic\w*|refunds?|commission|fees?)\b|باق[ةه]|اشتراك|اسعار|سعر|شروط|سياس|استرجاع|استرداد|فلوس|عمول[ةه]|رسوم/i;

export function dropStrayPointer<T extends Seg>(segments: T[], question: string): T[] {
  if (ABOUT_PLANS_OR_TERMS.test(question)) return segments;
  const cut = segments.map(s => {
    if (s.kind !== 'text' || typeof s.text !== 'string') return s;
    let text = s.text;
    for (const p of POINTER_SENTENCES) text = text.split(p).join('');
    return text === s.text
      ? s
      : { ...s, text: text.replace(/^\s+/, '').replace(/[ \t]{2,}/g, ' ') };
  });
  const kept = cut.filter(
    s => s.kind !== 'text' || (typeof s.text === 'string' && s.text.trim() !== '')
  );
  return kept.length ? (kept as T[]) : segments;
}
