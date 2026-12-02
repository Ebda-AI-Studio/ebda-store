/**
 * Arabic display of a journal memo. The stored memo is audit data and is never rewritten: this maps the memos the
 * ledger itself writes (a fixed set of English templates) to a catalogue key under `finance.journal.memoKnown`, and
 * anything else (a manual entry, a custom reversal reason) falls back to the stored text unchanged.
 */
interface MemoParts {
  memo: string | null;
  memoAr?: string | null;
  /** Journal entry source: 'manual' is a person's own memo, every other source is written by the ledger itself. */
  source?: string;
}

interface KnownMemo {
  key: string;
  values?: Record<string, string>;
}

const TEMPLATES: Array<[RegExp, string, string?]> = [
  [/^(?:order )?refund(?:ed)?(?: applied)?$/i, 'refundApplied'],
  [/^Reversal of (.+)$/, 'reversalOf', 'ref'],
  [/^Sale — Order (.+)$/, 'sale', 'ref'],
  [/^COGS — Order (.+)$/, 'cogs', 'ref'],
  [/^Expense — (.+)$/, 'expense', 'ref'],
  [/^PO receive — (.+)$/, 'poReceive', 'ref'],
  [/^Stock adjustment — (.+)$/, 'stockAdjustment', 'ref'],
  [/^Opening balance — inventory carried forward$/, 'openingBalance'],
];

function knownMemo(memo: string | null | undefined): KnownMemo | null {
  const text = (memo ?? '').trim();
  for (const [re, key, param] of TEMPLATES) {
    const m = re.exec(text);
    if (m) return param ? { key, values: { [param]: m[1] ?? '' } } : { key };
  }
  return null;
}

/** The catalogue keys (under `finance.journal.memoKnown`) this module can ask for. */
// pq-allow(unused-export): read by tests/unit/admin-dynamic-i18n-keys.test.ts, which proves every key exists in ar + en
export const MEMO_KNOWN_KEYS = TEMPLATES.map(([, key]) => key);

const HAS_ARABIC = /[؀-ۿ]/;

/**
 * What to show for an entry in the given locale. English: the stored memo. Arabic: the stored Arabic memo when it really is
 * Arabic, else the catalogue translation of a ledger template, else the stored memo.
 */
export function memoForLocale(
  e: MemoParts,
  locale: string,
  t: (key: string, values?: Record<string, string>) => string
): string | null {
  if (locale !== 'ar') return e.memo;
  if (e.memoAr && HAS_ARABIC.test(e.memoAr)) return e.memoAr;
  // only a ledger-written memo is mapped; a merchant's manual entry that happens to equal a template shows as stored
  const known = e.source && e.source !== 'manual' ? knownMemo(e.memo) : null;
  if (known) return t(`memoKnown.${known.key}`, known.values);
  return e.memo ?? e.memoAr ?? null;
}

const SOURCES = new Set([
  'order',
  'refund',
  'purchase_order',
  'expense',
  'stock_adjustment',
  'manual',
  'period_close',
  'opening_balance',
  'gateway_payout',
  'cod_remittance',
  'bank_import',
]);

/** Catalogue key (under `finance.journal`) for a journal entry source, or null for an unknown value. */
export function journalSourceKey(source: string): string | null {
  return SOURCES.has(source) ? `sourceLabel.${source}` : null;
}
