import { suggestSlug } from '../../../lib/onboarding-validation';

/**
 * THE integration point for store-link suggestions (brief B2.3 + foundation F7).
 *
 * Today this is the existing derivation (`suggestSlug`, Latin names only, so an Arabic-only name yields no suggestion).
 * When ebda-foundation v0.4.6 is re-vendored, replace the body with `suggestStoreSlugs(name)` from `@ebda/shared`
 * (which transliterates Arabic) and nothing else in the onboarding flow has to change: StoreStep takes the first
 * candidate to fill the link and the rest as "try one of these" chips when the link is taken.
 */
export function suggestStoreLinks(name: string): string[] {
  const one = suggestSlug(name);
  return one ? [one] : [];
}
