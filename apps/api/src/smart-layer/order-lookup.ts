/**
 * "Order ORD-TPOBKP-ESDNA", "ord tpobkp esdna", "tpobkp-esdna", "#ORD-TPOBKP-ESDNA." or the number typed with Arabic digits: one order, found in THIS
 * store in any spelling (live 2026-12-07: the assistant's order tool took a row id, so a number was "not found" for an order that exists).
 * The lookup is the admin's own: the exact number first (the shapes a number can have), then the orders search the admin's search box runs, the
 * hits compared by their letters and digits only. Every read is scoped to the store of the turn; another store's number is simply not found.
 */
import { OrderService } from '../services/order.service';
import { readInStoreContext } from '../lib/store-scoped-read';

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** Letters and digits only, upper case, Arabic-Indic digits written as Latin ones: the one spelling every typed form folds to. */
// pq-allow(unused-export): asserted by tests/unit/assistant-order-lookup.test.ts
export function orderKey(ref: string): string {
  return ref
    .replace(/[٠-٩]/g, d => String(ARABIC_DIGITS.indexOf(d)))
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** The exact stored shapes a typed number can mean: `<PREFIX>-<6>-<5>` (current), `<PREFIX>-<13 digits>-<8 hex>` (old), with or without the prefix. */
// pq-allow(unused-export): asserted by tests/unit/assistant-order-lookup.test.ts
export function numberCandidates(ref: string): string[] {
  const typed = ref
    .trim()
    .toUpperCase()
    .replace(/^#/, '')
    .replace(/[\s.,;:]+$/, '');
  const key = orderKey(ref);
  const out = new Set<string>();
  if (typed) out.add(typed);
  const dashed = (p: string, a: string, b: string) => out.add(`${p}-${a}-${b}`);
  let m = /^([A-Z]{2,5}?)([A-Z0-9]{6})([A-Z0-9]{5})$/.exec(key);
  if (m) dashed(m[1]!, m[2]!, m[3]!);
  m = /^([A-Z]{2,5}?)(\d{13})([0-9A-F]{8})$/.exec(key);
  if (m) dashed(m[1]!, m[2]!, m[3]!);
  m = /^([A-Z0-9]{6})([A-Z0-9]{5})$/.exec(key); // typed without the prefix
  if (m) dashed('ORD', m[1]!, m[2]!);
  return [...out];
}

type Svc = Pick<typeof OrderService, 'getByOrderNumber' | 'list'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The row id of the order a typed reference means, in this store; `null` = no such order here. A row id is passed through (the admin read still scopes it). */
export async function resolveOrderRef(
  storeId: string,
  ref: string,
  svc: Svc = OrderService
): Promise<string | null> {
  const typed = ref.trim();
  if (!typed) return null;
  if (UUID.test(typed)) return typed;
  const key = orderKey(typed);
  if (key.length < 4) return null;
  return readInStoreContext(storeId, async () => {
    for (const number of numberCandidates(typed)) {
      try {
        const o = (await svc.getByOrderNumber(storeId, number)) as { id?: string } | null;
        if (o?.id) return o.id;
      } catch {
        /* 404 = not this spelling */
      }
    }
    // The admin search box: by number, by the longest chunk of it too (a number typed with spaces or half of it).
    const chunks = typed.split(/[^A-Za-z0-9٠-٩]+/).filter(Boolean);
    const longest = chunks.sort((a, b) => b.length - a.length)[0] ?? typed;
    for (const search of new Set([typed.toUpperCase(), longest])) {
      if (search.length < 3) continue;
      try {
        const r = (await svc.list(storeId, { search, limit: 20 })) as {
          orders?: Array<{ id: string; orderNumber: string }>;
        };
        const hits = (r.orders ?? []).filter(o => orderKey(o.orderNumber) === key);
        if (hits.length) return hits[0]!.id;
        const part = (r.orders ?? []).filter(
          o => key.length >= 6 && orderKey(o.orderNumber).includes(key)
        );
        if (part.length === 1) return part[0]!.id;
      } catch {
        /* a search that matches too many orders is not a lookup */
      }
    }
    return null;
  });
}
