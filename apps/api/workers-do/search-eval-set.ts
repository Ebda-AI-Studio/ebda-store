/**
 * Fixed storefront search evaluation set (Ruling SEARCH-EVAL-FRANCO-1): five shop types, so the lexical search is not tuned to
 * jewellery alone. SYNTHETIC catalogues written the way Egyptian merchants title products, with the search words a model writes
 * (Latin spellings WITHOUT digits, some products with no words at all: searchTerms null, the audited gap). Queries are what
 * shoppers type; the first group is the live audit of 2026-12-07 (Amelia jewellery, demo fashion).
 * Scored by `search-eval-franco.test.ts` on workerd with the real DO index. No AI and no embedding is involved: this set measures
 * the deterministic keyword leg only.
 */
interface EvalProduct {
  key: string;
  name: string;
  nameAr: string;
  searchTerms: string | null;
  description?: string;
}
// pq-allow(unused-export): test seam, imported by apps/api/workers-do/search-eval-franco.test.ts
export type EvalClass = 'franco-digit' | 'franco-letters' | 'egyptian' | 'plain' | 'nonsense';
interface EvalQuery {
  q: string;
  cls: EvalClass;
  /** Every one of these must be returned. */
  expect: string[];
  /** When set, nothing outside this list may be returned (precision: queries that already matched must not change). */
  only?: string[];
}
interface EvalShop {
  shop: string;
  products: EvalProduct[];
  queries: EvalQuery[];
}

// pq-allow(unused-export): test seam, imported by apps/api/workers-do/search-eval-franco.test.ts
export const EVAL_SHOPS: EvalShop[] = [
  {
    shop: 'jewellery',
    products: [
      {
        key: 'ring-signet',
        name: 'Signal Signet Ring',
        nameAr: 'خاتم سيجنال',
        searchTerms: 'khatem, khatim, khawatim',
      },
      { key: 'ring-gold', name: '21k gold ring', nameAr: 'خاتم ذهب عيار 21', searchTerms: null },
      { key: 'ring-tide', name: 'Low Tide Ring', nameAr: 'خاتم لو تايد', searchTerms: 'khatem' },
      {
        key: 'ear-echo',
        name: 'Echo Earrings',
        nameAr: 'حلق إيكو',
        searchTerms: 'halaq, hala2, helq',
      },
      { key: 'ear-current', name: 'Current Earrings', nameAr: 'حلق كارنت', searchTerms: null },
      { key: 'brac-shore', name: 'Shore Bracelet', nameAr: 'أسورة الشاطئ', searchTerms: 'eswera' },
      { key: 'brac-calm', name: 'Calm Rings Bracelet', nameAr: 'إسورة كالم', searchTerms: null },
      {
        key: 'neck-deep',
        name: 'Deep Water Necklace',
        nameAr: 'قلادة ديب ووتر',
        searchTerms: 'salsela',
      },
      { key: 'chain-52', name: 'Fifty-Two Chain', nameAr: 'سلسلة فيفتي تو', searchTerms: null },
    ],
    queries: [
      {
        q: '5atem',
        cls: 'franco-digit',
        expect: ['ring-signet', 'ring-gold', 'ring-tide'],
        only: ['ring-signet', 'ring-gold', 'ring-tide'],
      },
      {
        q: '7ala2',
        cls: 'franco-digit',
        expect: ['ear-echo', 'ear-current'],
        only: ['ear-echo', 'ear-current'],
      },
      { q: '5atem dahab', cls: 'franco-digit', expect: ['ring-gold'] },
      { q: 'silsila', cls: 'franco-letters', expect: ['chain-52'] },
      { q: 'eswera', cls: 'franco-letters', expect: ['brac-shore', 'brac-calm'] },
      { q: 'qelada', cls: 'franco-letters', expect: ['neck-deep'] },
      { q: 'khatem', cls: 'franco-letters', expect: ['ring-signet', 'ring-gold', 'ring-tide'] },
      { q: 'دبلة', cls: 'egyptian', expect: ['ring-signet', 'ring-gold', 'ring-tide'] },
      { q: 'غويشة', cls: 'egyptian', expect: ['brac-shore', 'brac-calm'] },
      {
        q: 'خاتم',
        cls: 'plain',
        expect: ['ring-signet', 'ring-gold', 'ring-tide'],
        only: ['ring-signet', 'ring-gold', 'ring-tide'],
      },
      {
        q: 'ring',
        cls: 'plain',
        expect: ['ring-signet', 'ring-gold', 'ring-tide'],
        only: ['ring-signet', 'ring-gold', 'ring-tide', 'brac-calm', 'ear-echo', 'ear-current'],
      },
      {
        q: 'earrings',
        cls: 'plain',
        expect: ['ear-echo', 'ear-current'],
        only: ['ear-echo', 'ear-current'],
      },
      { q: 'xyzzyq', cls: 'nonsense', expect: [], only: [] },
      { q: 'laptop charger', cls: 'nonsense', expect: [], only: [] },
      { q: 'gold chain watch', cls: 'nonsense', expect: [], only: [] },
    ],
  },
  {
    shop: 'fashion',
    products: [
      {
        key: 'abaya-crepe',
        name: 'Crepe abaya',
        nameAr: 'عباية كريب',
        searchTerms: 'abaya, abayah',
      },
      { key: 'abaya-linen', name: 'Linen abaya', nameAr: 'عباية كتان', searchTerms: null },
      {
        key: 'kaftan',
        name: 'Velvet kaftan',
        nameAr: 'قفطان قطيفة',
        searchTerms: 'kaftan, qaftan',
      },
      { key: 'shawl', name: 'Silk shawl', nameAr: 'شال حرير', searchTerms: 'shal' },
      { key: 'scarf', name: 'Chiffon scarf', nameAr: 'طرحة شيفون', searchTerms: 'tarha' },
      { key: 'scarf-set', name: 'Cotton scarf set', nameAr: 'طقم طرح قطن', searchTerms: null },
      {
        key: 'dress',
        name: 'Satin evening dress',
        nameAr: 'فستان سهرة ساتان',
        searchTerms: 'fostan, sahra',
      },
      {
        key: 'sneakers',
        name: 'Leather sneakers size 38',
        nameAr: 'حذاء رياضي جلد',
        searchTerms: 'kotshy',
        description: 'Available in size 38 and 40',
      },
      { key: 'bag', name: 'Leather handbag', nameAr: 'شنطة يد جلد', searchTerms: null },
    ],
    queries: [
      {
        q: '3abaya',
        cls: 'franco-digit',
        expect: ['abaya-crepe', 'abaya-linen'],
        only: ['abaya-crepe', 'abaya-linen'],
      },
      { q: 'tar7a', cls: 'franco-digit', expect: ['scarf', 'scarf-set'] },
      { q: '3abaya kitan', cls: 'franco-digit', expect: ['abaya-linen'] },
      { q: 'shanta', cls: 'franco-letters', expect: ['bag'] },
      { q: 'qaftan', cls: 'franco-letters', expect: ['kaftan'] },
      { q: 'fostan', cls: 'franco-letters', expect: ['dress'] },
      { q: 'جزمة', cls: 'egyptian', expect: ['sneakers'] },
      { q: 'كوتشي', cls: 'egyptian', expect: ['sneakers'] },
      { q: 'size 38', cls: 'plain', expect: ['sneakers'], only: ['sneakers'] },
      {
        q: 'عباية',
        cls: 'plain',
        expect: ['abaya-crepe', 'abaya-linen'],
        only: ['abaya-crepe', 'abaya-linen'],
      },
      { q: 'kaftan', cls: 'plain', expect: ['kaftan'], only: ['kaftan'] },
      // English words the shop does not stock: their dropped-vowel Arabic spellings (gold = جلد, leather) must not match
      { q: 'gold', cls: 'nonsense', expect: [], only: [] },
      { q: 'red', cls: 'nonsense', expect: [], only: [] },
    ],
  },
  {
    shop: 'electronics',
    products: [
      {
        key: 'iphone',
        name: 'iPhone 15 Pro',
        nameAr: 'هاتف آيفون 15 برو',
        searchTerms: 'iphone, ايفون',
      },
      {
        key: 'galaxy',
        name: 'Samsung Galaxy S24',
        nameAr: 'هاتف سامسونج جالاكسي S24',
        searchTerms: null,
      },
      { key: 'charger', name: 'Fast Charger 65W', nameAr: 'شاحن سريع 65 وات', searchTerms: null },
      {
        key: 'headphones',
        name: 'Wireless Headphones',
        nameAr: 'سماعات لاسلكية',
        searchTerms: null,
      },
      { key: 'tv', name: 'Smart TV 55 inch', nameAr: 'شاشة ذكية 55 بوصة', searchTerms: null },
    ],
    queries: [
      { q: 'sha7en', cls: 'franco-digit', expect: ['charger'], only: ['charger'] },
      { q: 'sama3a', cls: 'franco-digit', expect: ['headphones'] },
      { q: 'shasha', cls: 'franco-letters', expect: ['tv'] },
      { q: 'موبايل', cls: 'egyptian', expect: ['iphone', 'galaxy'], only: ['iphone', 'galaxy'] },
      { q: 'iphone 15', cls: 'plain', expect: ['iphone'], only: ['iphone'] },
      { q: 'galaxy s24', cls: 'plain', expect: ['galaxy'], only: ['galaxy'] },
      { q: '65w', cls: 'plain', expect: ['charger'], only: ['charger'] },
      { q: 'smart tv', cls: 'plain', expect: ['tv'], only: ['tv'] },
      { q: 'qwertzz', cls: 'nonsense', expect: [], only: [] },
      { q: 'hat', cls: 'nonsense', expect: [], only: [] },
      { q: 'pen', cls: 'nonsense', expect: [], only: [] },
    ],
  },
  {
    shop: 'food',
    products: [
      { key: '7up', name: '7up 330ml', nameAr: 'سفن أب 330 مل', searchTerms: null },
      { key: 'rice', name: 'Basmati rice 1kg', nameAr: 'أرز بسمتي 1 كجم', searchTerms: null },
      { key: 'cheese', name: 'White cheese', nameAr: 'جبنة بيضاء', searchTerms: null },
      { key: 'honey', name: 'Black seed honey', nameAr: 'عسل حبة البركة', searchTerms: 'asal' },
      { key: 'chicken', name: 'Frozen chicken', nameAr: 'فراخ مجمدة', searchTerms: null },
    ],
    queries: [
      { q: '3asal', cls: 'franco-digit', expect: ['honey'], only: ['honey'] },
      { q: 'ferakh', cls: 'franco-letters', expect: ['chicken'] },
      { q: 'gebna', cls: 'franco-letters', expect: ['cheese'] },
      { q: 'رز', cls: 'egyptian', expect: ['rice'] },
      { q: 'فراخ', cls: 'egyptian', expect: ['chicken'], only: ['chicken'] },
      { q: '7up', cls: 'plain', expect: ['7up'], only: ['7up'] },
      { q: 'cheese', cls: 'plain', expect: ['cheese'], only: ['cheese'] },
      { q: 'asal', cls: 'plain', expect: ['honey'] },
      { q: 'set', cls: 'nonsense', expect: [], only: [] },
      { q: 'tea', cls: 'nonsense', expect: [], only: [] },
      { q: 'bag', cls: 'nonsense', expect: [], only: [] },
    ],
  },
  {
    shop: 'beauty',
    products: [
      { key: 'perfume', name: 'Oud perfume 50ml', nameAr: 'عطر عود 50 مل', searchTerms: null },
      { key: 'lipstick', name: 'Matte lipstick', nameAr: 'أحمر شفاه مات', searchTerms: 'rouge' },
      { key: 'nail', name: 'Nail polish', nameAr: 'طلاء أظافر', searchTerms: null },
      { key: 'shampoo', name: 'Argan shampoo', nameAr: 'شامبو أرجان', searchTerms: null },
      { key: 'kohl', name: 'Kohl eyeliner', nameAr: 'كحل عيون', searchTerms: null },
    ],
    queries: [
      { q: '3oud', cls: 'franco-digit', expect: ['perfume'] },
      { q: 'a7mar shafa', cls: 'franco-digit', expect: ['lipstick'] },
      { q: 'shambo', cls: 'franco-letters', expect: ['shampoo'] },
      { q: 'برفان', cls: 'egyptian', expect: ['perfume'], only: ['perfume'] },
      { q: 'مناكير', cls: 'egyptian', expect: ['nail'] },
      { q: 'روج', cls: 'egyptian', expect: ['lipstick'] },
      { q: 'kohl', cls: 'plain', expect: ['kohl'], only: ['kohl'] },
      { q: 'perfume', cls: 'plain', expect: ['perfume'], only: ['perfume'] },
      { q: 'cap', cls: 'nonsense', expect: [], only: [] },
    ],
  },
];
