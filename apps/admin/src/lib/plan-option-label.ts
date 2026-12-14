/**
 * The plan name in the super-admin "assign a plan" list. The raw plan code ("founding_free") is an internal key: it is added only
 * to tell apart two plans that show the same name.
 */
export function planOptionName<P extends { code: string }>(
  plan: P,
  all: P[],
  nameOf: (p: P) => string
): string {
  const name = nameOf(plan);
  return all.filter(o => nameOf(o) === name).length > 1 ? `${name} (${plan.code})` : name;
}
