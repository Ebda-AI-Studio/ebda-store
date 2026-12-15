// DO twin of `allocateLineVat` (apps/api/src/services/fiscal-document-lines.ts), the per-line VAT of a v2 sale document. The Postgres file stays the
// reference: the contract test compares the documents of both backends field for field, so a drift in any line below fails the build.
// (packages/repo cannot import from apps/api, hence the copy; the pure logic is identical.)

export interface VatLine {
  kind: 'item' | 'bundle' | 'shipping' | 'cod_fee' | 'extra';
  amount: number;
}

export function allocateLineVat(
  lines: VatLine[],
  discount: number,
  vat: number,
  vatRateBps: number | null,
  taxIncludedInPrice: boolean
): {
  shares: Array<{ vatRateBps: number | null; vatAmount: number }> | null;
  fallback: boolean;
} {
  const amounts = new Array<number>(lines.length).fill(0);
  // an extra line is outside the VAT base: it prints 0%, never the order's rate
  const shares = lines.map(l => ({
    vatRateBps: l.kind === 'extra' ? 0 : vatRateBps,
    vatAmount: 0,
  }));
  if (vat <= 0) return { shares, fallback: false };

  const isGoods = (l: Pick<VatLine, 'kind'>) => l.kind === 'item' || l.kind === 'bundle';
  const goodsTotal = lines.reduce((n, l) => n + (isGoods(l) ? Math.max(0, l.amount) : 0), 0);
  const lastGoods = lines.reduce((acc, l, i) => (isGoods(l) && l.amount > 0 ? i : acc), -1);
  let given = 0;
  const base = lines.map((l, i) => {
    if (l.kind === 'extra') return 0; // outside the order's VAT base
    if (!isGoods(l) || l.amount <= 0 || goodsTotal <= 0) return Math.max(0, l.amount);
    const share =
      i === lastGoods
        ? Math.min(l.amount, Math.max(0, discount - given))
        : Math.min(l.amount, Math.round((discount * l.amount) / goodsTotal));
    given += share;
    return l.amount - share;
  });
  const taxed = base.map((b, i) => (b > 0 ? i : -1)).filter(i => i >= 0);

  let fallback = false;
  if (vatRateBps != null && taxed.length) {
    const own = base.map(b =>
      Math.round(
        taxIncludedInPrice ? (b * vatRateBps) / (10000 + vatRateBps) : (b * vatRateBps) / 10000
      )
    );
    const sum = own.reduce((n, v) => n + v, 0);
    const lastTaxed = taxed[taxed.length - 1]!;
    const adjusted = own[lastTaxed]! + (vat - sum);
    if (Math.abs(vat - sum) <= lines.length && adjusted >= 0) {
      own[lastTaxed] = adjusted;
      own.forEach((v, i) => (amounts[i] = v));
    } else fallback = true;
  } else fallback = true;

  if (fallback) {
    const weight = base.reduce((n, b) => n + b, 0);
    if (weight <= 0) return { shares: null, fallback: true };
    const floors = base.map(b => Math.floor((vat * b) / weight));
    let left = vat - floors.reduce((n, v) => n + v, 0);
    const order = base
      .map((b, i) => ({ i, rem: (vat * b) % weight }))
      .filter(x => base[x.i]! > 0)
      .sort((a, b) => b.rem - a.rem || b.i - a.i);
    for (let k = 0; left > 0; k++, left--) floors[order[k % order.length]!.i]! += 1;
    floors.forEach((v, i) => (amounts[i] = v));
  }

  amounts.forEach((v, i) => (shares[i]!.vatAmount = v));
  // Invariant of an issued, immutable document: no negative line, lines sum to the order VAT.
  if (amounts.some(v => v < 0) || amounts.reduce((n, v) => n + v, 0) !== vat)
    return { shares: null, fallback: true };
  return { shares, fallback };
}
