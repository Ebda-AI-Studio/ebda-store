import { DEMO_STORES, egp } from './demo-stores';
import type { Locale } from './site';

/**
 * The ONE example order of the studio home: the storefront in the hero, the customer's InstaPay screen and the merchant's receipt all
 * show this same order (one product, paid by InstaPay), so the page tells one story. Sample names and numbers from the demo store's data;
 * every visual that uses it is labelled as an example.
 */
const store = DEMO_STORES.dahab;
const product = store.products[1];

export const EXAMPLE_ORDER = {
  no: '1042',
  /** Whole pounds: one unit of the product. */
  total: product.price,
  storeName: (l: Locale) => store.name[l],
  productName: (l: Locale) => product.name[l],
  money: (l: Locale) => egp(l, product.price),
} as const;
