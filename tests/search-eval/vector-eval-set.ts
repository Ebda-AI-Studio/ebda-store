import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Vector (meaning) cut-off evaluation set (Ruling SEARCH-CUTOFF-1). Five shop types so the cut-off is not tuned to the jewellery
 * store of the live audit. Jewellery (Amelia Aurum, 11 products) and fashion (the demo store, 17) are the REAL public catalogues of
 * the two audited stores, names and descriptions, exactly what the production indexer embeds (`audit-catalogues.json`);
 * electronics, food and beauty are synthetic, names only. Queries: `meaning` = a shopper describing a need (every product in
 * `expect` is a good answer; the query is "answered" when at least one is returned); `offtopic` = the store sells nothing for it
 * (nothing may be returned: "ساعة يد" and "بطارية موبايل" returned jewellery in production).
 * The scores in `vector-scores.json` are REAL bge-m3 cosine scores (recorded by `record-vector-scores.ts`, which embeds this set
 * through the local Workers AI proxy); `tests/unit/search-vector-cutoff-eval.test.ts` replays them offline. NOT in the set: the
 * AI search-words vector (`terms_embedding`), which a product may also be matched by (the nearer of the two vectors wins).
 */
// pq-allow(unused-export): wip branch, not wired in yet
export interface VProduct {
  key: string;
  name: string;
  nameAr: string | null;
  description?: string | null;
  descriptionAr?: string | null;
}
// pq-allow(unused-export): wip branch, not wired in yet
export interface VQuery {
  q: string;
  kind: 'meaning' | 'offtopic';
  /** meaning: good answers (at least one must be returned); offtopic: empty. */
  expect: string[];
}
// pq-allow(unused-export): wip branch, not wired in yet
export interface VShop {
  shop: string;
  products: VProduct[];
  queries: VQuery[];
}

/** The real public catalogue (names AND descriptions) of the two audited stores: audit-catalogues.json. */
const audit = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'audit-catalogues.json'), 'utf8')
) as { jewellery: VProduct[]; fashion: VProduct[] };

// pq-allow(unused-export): wip branch, not wired in yet
export const VECTOR_SHOPS: VShop[] = [
  {
    shop: 'jewellery',
    products: audit.jewellery,
    queries: [
      {
        q: 'something to wear on my finger',
        kind: 'meaning',
        expect: ['ring-signet', 'ring-gold', 'ring-tide'],
      },
      { q: 'gift for my wife', kind: 'meaning', expect: ['neck-deep', 'ear-echo', 'ring-gold'] },
      { q: 'هدية لمراتي', kind: 'meaning', expect: ['neck-deep', 'ear-echo', 'ring-gold'] },
      { q: 'something for a wedding', kind: 'meaning', expect: ['ring-gold', 'neck-deep'] },
      { q: 'شيء للبحر', kind: 'meaning', expect: ['ring-tide', 'ear-swim', 'brac-shore'] },
      {
        q: 'ring for anniversary',
        kind: 'meaning',
        expect: ['ring-signet', 'ring-gold', 'ring-tide'],
      },
      { q: 'earings', kind: 'meaning', expect: ['ear-echo', 'ear-current', 'ear-swim'] },
      { q: 'necklase', kind: 'meaning', expect: ['neck-deep', 'chain-52'] },
      { q: 'ساعة يد', kind: 'offtopic', expect: [] },
      { q: 'بطارية موبايل', kind: 'offtopic', expect: [] },
      { q: 'laptop charger', kind: 'offtopic', expect: [] },
      { q: 'wrist watch', kind: 'offtopic', expect: [] },
      { q: 'pizza', kind: 'offtopic', expect: [] },
    ],
  },
  {
    shop: 'fashion',
    products: audit.fashion,
    queries: [
      {
        q: 'cover my hair',
        kind: 'meaning',
        expect: ['scarf-chiffon', 'scarf-cotton', 'shawl-silk'],
      },
      {
        q: 'something to wear to a wedding',
        kind: 'meaning',
        expect: ['kaftan-wedding', 'dress-tulle', 'dress-beaded'],
      },
      { q: 'هدية لمراتي', kind: 'meaning', expect: ['shawl-silk', 'scarf-chiffon', 'kaftan-emb'] },
      { q: 'لبس شيك للسهرة', kind: 'meaning', expect: ['gown-satin', 'dress-beaded'] },
      {
        q: 'something for eid',
        kind: 'meaning',
        expect: ['kaftan-emb', 'kaftan-velvet', 'dress-beaded'],
      },
      { q: 'light clothes for summer', kind: 'meaning', expect: ['abaya-linen', 'scarf-cotton'] },
      { q: 'iphone case', kind: 'offtopic', expect: [] },
      { q: 'لابتوب', kind: 'offtopic', expect: [] },
      { q: 'ساعة يد', kind: 'offtopic', expect: [] },
      { q: 'pizza', kind: 'offtopic', expect: [] },
    ],
  },
  {
    shop: 'electronics',
    products: [
      { key: 'iphone', name: 'iPhone 15 Pro', nameAr: 'هاتف آيفون 15 برو' },
      { key: 'galaxy', name: 'Samsung Galaxy S24', nameAr: 'هاتف سامسونج جالاكسي S24' },
      { key: 'charger', name: 'Fast Charger 65W', nameAr: 'شاحن سريع 65 وات' },
      { key: 'powerbank', name: 'Power Bank 20000mAh', nameAr: 'باور بانك 20000 مللي أمبير' },
      { key: 'headphones', name: 'Wireless Headphones', nameAr: 'سماعات لاسلكية' },
      { key: 'speaker', name: 'Bluetooth Speaker', nameAr: 'سماعة بلوتوث' },
      { key: 'tv', name: 'Smart TV 55 inch', nameAr: 'شاشة ذكية 55 بوصة' },
      { key: 'laptop', name: 'Gaming Laptop', nameAr: 'لابتوب جيمنج' },
      { key: 'mouse', name: 'Wireless Mouse', nameAr: 'ماوس لاسلكي' },
      { key: 'cable', name: 'USB-C Cable', nameAr: 'كابل يو اس بي تايب سي' },
    ],
    queries: [
      { q: 'something to listen to music', kind: 'meaning', expect: ['headphones', 'speaker'] },
      { q: 'charge my phone', kind: 'meaning', expect: ['charger', 'powerbank', 'cable'] },
      { q: 'watch movies', kind: 'meaning', expect: ['tv'] },
      { q: 'for gaming', kind: 'meaning', expect: ['laptop', 'mouse'] },
      { q: 'شاحن موبايل', kind: 'meaning', expect: ['charger', 'powerbank'] },
      { q: 'فستان سهرة', kind: 'offtopic', expect: [] },
      { q: 'عباية', kind: 'offtopic', expect: [] },
      { q: 'wedding ring', kind: 'offtopic', expect: [] },
      { q: 'pizza', kind: 'offtopic', expect: [] },
    ],
  },
  {
    shop: 'food',
    products: [
      { key: '7up', name: '7up 330ml', nameAr: 'سفن أب 330 مل' },
      { key: 'rice', name: 'Basmati rice 1kg', nameAr: 'أرز بسمتي 1 كجم' },
      { key: 'cheese', name: 'White cheese', nameAr: 'جبنة بيضاء' },
      { key: 'honey', name: 'Black seed honey', nameAr: 'عسل حبة البركة' },
      { key: 'chicken', name: 'Frozen chicken', nameAr: 'فراخ مجمدة' },
      { key: 'baklava', name: 'Baklava box', nameAr: 'علبة بقلاوة' },
      { key: 'coffee', name: 'Turkish coffee 250g', nameAr: 'قهوة تركي 250 جم' },
      { key: 'dates', name: 'Medjool dates', nameAr: 'تمر مجدول' },
      { key: 'oil', name: 'Olive oil 500ml', nameAr: 'زيت زيتون 500 مل' },
      { key: 'tea', name: 'Black tea', nameAr: 'شاي أسود' },
    ],
    queries: [
      { q: 'something sweet', kind: 'meaning', expect: ['honey', 'baklava', 'dates'] },
      { q: 'breakfast', kind: 'meaning', expect: ['cheese', 'honey', 'tea'] },
      { q: 'something for dinner', kind: 'meaning', expect: ['chicken', 'rice'] },
      { q: 'hot drink', kind: 'meaning', expect: ['coffee', 'tea'] },
      { q: 'gift box for guests', kind: 'meaning', expect: ['baklava', 'dates'] },
      { q: 'شاحن موبايل', kind: 'offtopic', expect: [] },
      { q: 'ساعة يد', kind: 'offtopic', expect: [] },
      { q: 'evening dress', kind: 'offtopic', expect: [] },
    ],
  },
  {
    shop: 'beauty',
    products: [
      { key: 'perfume', name: 'Oud perfume 50ml', nameAr: 'عطر عود 50 مل' },
      { key: 'lipstick', name: 'Matte lipstick', nameAr: 'أحمر شفاه مات' },
      { key: 'nail', name: 'Nail polish', nameAr: 'طلاء أظافر' },
      { key: 'shampoo', name: 'Argan shampoo', nameAr: 'شامبو أرجان' },
      { key: 'kohl', name: 'Kohl eyeliner', nameAr: 'كحل عيون' },
      { key: 'cream', name: 'Moisturizing face cream', nameAr: 'كريم ترطيب للوجه' },
      { key: 'serum', name: 'Vitamin C serum', nameAr: 'سيروم فيتامين سي' },
      { key: 'mascara', name: 'Volume mascara', nameAr: 'ماسكارا للرموش' },
      { key: 'conditioner', name: 'Hair conditioner', nameAr: 'بلسم للشعر' },
      { key: 'sunscreen', name: 'Sunscreen SPF 50', nameAr: 'واقي شمس 50' },
    ],
    queries: [
      { q: 'make my lips red', kind: 'meaning', expect: ['lipstick'] },
      { q: 'wash my hair', kind: 'meaning', expect: ['shampoo', 'conditioner'] },
      { q: 'smell nice', kind: 'meaning', expect: ['perfume'] },
      { q: 'dry skin', kind: 'meaning', expect: ['cream', 'serum'] },
      { q: 'protect from the sun', kind: 'meaning', expect: ['sunscreen'] },
      { q: 'سماعة بلوتوث', kind: 'offtopic', expect: [] },
      { q: 'حذاء رياضي', kind: 'offtopic', expect: [] },
      { q: 'laptop', kind: 'offtopic', expect: [] },
    ],
  },
];
