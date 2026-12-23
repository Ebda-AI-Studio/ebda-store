/**
 * The supplier the reorder rules give an item: the variant's own rule, else the whole-product rule, else nobody. The reorder
 * scan and the draft purchase order both ask here, so a variant rule that names no supplier cannot send the two to different
 * ones (row 437). Pass the product's ACTIVE rules only. A removed supplier counts as none: removing it leaves the rules
 * pointing at it, so select `preferredSupplier.deletedAt` with them.
 */
export function ruleSupplierId(
  rules: ReadonlyArray<{
    variantId: string | null;
    preferredSupplierId: string | null;
    preferredSupplier?: { deletedAt: Date | null } | null;
  }>,
  variantId: string | null
): string | null {
  const of = (v: string | null) => {
    const rule = rules.find(r => r.variantId === v);
    return rule?.preferredSupplier?.deletedAt ? null : rule?.preferredSupplierId;
  };
  return (variantId ? of(variantId) : null) ?? of(null) ?? null;
}
