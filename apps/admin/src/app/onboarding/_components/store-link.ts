import { suggestStoreSlugs } from '@ebda/shared';

/**
 * THE integration point for store-link suggestions (brief B2.3 + foundation F7).
 *
 * An Arabic store name is written out in Latin letters first (foundation `suggestStoreSlugs`), so a shop called
 * «متجر منى» gets `mtgr-mna` and not an empty address. StoreStep takes the first candidate to fill the link and the
 * rest as "try one of these" chips when the link is taken. A name too short to make an address gives `[]`.
 */
export function suggestStoreLinks(name: string): string[] {
  return suggestStoreSlugs(name);
}
