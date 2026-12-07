import type { SyncSql } from './sync-sql';

/**
 * Shopper erasure in the assistant's change cards (`sl_previews`, `sl_applied`). A card keeps its arguments, rows and restore values as they are, so it can hold a
 * shopper's name, phone or address. The shopper's data is blanked IN PLACE; who changed what, with which tool and when, stays, and so do approvals and decisions.
 *
 * Found by STRUCTURE only: a value of the arguments or the restore data that IS one of the shopper's ids, or, in the tools below that take a customer's contact
 * details, their PROVEN e-mail or phone. Never by a name and never in free text, labels or the summary: a shopper picks their own name, so a text match would let an erasure reach records of other changes.
 * A card that names the person without any of these keeps that name until the 90-day clean-up (`purgeBefore`).
 */
const CONTACT_TOOLS: ReadonlySet<string> = new Set([
  'order_create_phone',
  'order_invoice_email',
  'whatsapp_consent_revoke',
]);
const PERSONAL =
  /^(name|customerName|firstName|lastName|businessName|phone|email|to|address|address1|address2|city|street|note|notes|reason|reply|comment|text)$/;
const GONE = { ar: 'بيانات اتمسحت', en: 'erased data' };
const SUMMARY = {
  ar: 'التغيير ده فيه بيانات عميل اتمسحت بطلب مسح الحساب.',
  en: 'This change held the data of a customer whose account was erased.',
};

type Obj = Record<string, unknown>;
/** `customerId`: the person a row is about, stored by the tool (`forCustomer` in the assistant kit). */
type CardRow = { label: Obj; before?: unknown; after?: unknown; customerId?: string };
interface CardSubject {
  /** Account id, CRM ids, order ids and the ids of what hangs on them. */
  ids: string[];
  /** Only contact details proven to be the shopper's. */
  emails: string[];
  phones: string[];
}

const last10 = (v: string): string => {
  // a number typed with Arabic digits is the same number
  const d = [...v]
    .map(c => {
      const n = c.charCodeAt(0) - 0x0660;
      return n >= 0 && n <= 9 ? String(n) : c;
    })
    .join('')
    .replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-10) : '';
};

export function redactCards(db: SyncSql, s: CardSubject): number {
  const ids = new Set(s.ids.filter(Boolean));
  const emails = new Set(s.emails.map(e => e.trim().toLowerCase()).filter(Boolean));
  const phones = new Set(s.phones.map(last10).filter(Boolean));
  const isTheirs = (v: unknown, contact: boolean): boolean =>
    typeof v === 'string' &&
    (ids.has(v) ||
      (contact && (emails.has(v.trim().toLowerCase()) || phones.has(last10(v) || '-'))));

  /** Blanks the personal fields of every object that carries one of the person's values; returns whether one was found. */
  const clean = (node: unknown, contact: boolean, erased: Set<string>): boolean => {
    if (node === null || typeof node !== 'object') return false;
    if (Array.isArray(node))
      return node.map(x => isTheirs(x, contact) || clean(x, contact, erased)).some(Boolean);
    const o = node as Obj;
    const here = Object.values(o).some(v => isTheirs(v, contact));
    if (here)
      for (const [k, v] of Object.entries(o))
        if (PERSONAL.test(k) && typeof v === 'string' && v) {
          erased.add(v);
          o[k] = null;
        }
    const below = Object.values(o).map(v => clean(v, contact, erased));
    return here || below.some(Boolean);
  };

  let n = 0;
  const pages = (table: 'sl_previews' | 'sl_applied', each: (id: string, rec: Obj) => void) => {
    for (let after = 0; ; ) {
      const page = db.all(
        `SELECT rowid AS r, id, json FROM ${table} WHERE rowid > ? ORDER BY rowid LIMIT 200`,
        [after]
      );
      for (const r of page) each(String(r.id), JSON.parse(String(r.json)) as Obj);
      if (page.length < 200) return;
      after = page[page.length - 1]!.r as number;
    }
  };
  const touched = new Set<string>();
  pages('sl_previews', (id, rec) => {
    const contact = CONTACT_TOOLS.has(String(rec.tool));
    const draft = (rec.draft ?? {}) as Obj;
    const args = (rec.args ?? {}) as Obj;
    // a card whose own target is this person (or their order, review, return): every row is about them. In a list of people only their own entry is.
    const about = Object.values(args).some(v => isTheirs(v, contact));
    const erased = new Set<string>();
    const found = [clean(args, contact, erased), clean(draft.payload, contact, erased)];
    if (!found.some(Boolean)) return;
    const rows = (draft.rows ?? []) as CardRow[];
    const marked = rows.some(r => r.customerId);
    for (const r of rows) {
      const person = r.label.ar === r.label.en || String(r.label.en).startsWith('Balance of ');
      // the row's own stored link decides; a card from before the links loses all its rows about people
      const theirs = r.customerId ? ids.has(r.customerId) : !marked && person;
      if (theirs) r.label = { ...GONE };
      for (const side of ['before', 'after'] as const)
        if (r[side] != null && (theirs || about || erased.has(String(r[side]))))
          r[side] = { ...GONE };
    }
    draft.summary = { ...SUMMARY };
    touched.add(id);
    db.run(
      // an open card can no longer be confirmed: what it would write is gone
      `UPDATE sl_previews SET json = ?, status = CASE status WHEN 'open' THEN 'superseded' ELSE status END WHERE id = ?`,
      [JSON.stringify(rec), id]
    );
    n += 1;
  });
  pages('sl_applied', (id, rec) => {
    if (!rec.inverse) return;
    const contact = CONTACT_TOOLS.has(String(rec.tool));
    if (!touched.has(String(rec.previewId)) && !clean(rec.inverse, contact, new Set())) return;
    // an undo would write the person back: the undo route answers "this change cannot be undone"
    db.run('UPDATE sl_applied SET json = ? WHERE id = ?', [
      JSON.stringify({ ...rec, inverse: null, undo: 'irreversible' }),
      id,
    ]);
  });
  return n;
}
