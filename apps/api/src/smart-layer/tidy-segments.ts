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
