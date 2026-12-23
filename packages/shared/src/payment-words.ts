/**
 * How a payment is named to people, in one place for the order page, the receipt and the invoice: the payment company or way
 * (`provider`) and the free-form `method` strings they write. An unknown value gets a neutral word, never the stored code.
 */
type Words = readonly [en: string, ar: string];
type Lang = 'ar' | 'en';

const PROVIDER: Record<string, Words> = {
  cod: ['Cash on delivery', 'الدفع عند الاستلام'],
  instapay: ['InstaPay', 'إنستاباي'],
  paymob: ['Paymob', 'باي موب'],
  kashier: ['Kashier', 'كاشير'],
  fawry: ['Fawry', 'فوري'],
  geidea: ['Geidea', 'جيديا'],
};

const METHOD: Record<string, Words> = {
  cash: ['Cash', 'كاش'],
  cod: ['Cash on delivery', 'الدفع عند الاستلام'],
  instapay: ['InstaPay', 'إنستاباي'],
  card: ['Card', 'بطاقة'],
  credit_card: ['Credit card', 'بطاقة ائتمان'],
  debit_card: ['Debit card', 'بطاقة خصم'],
  meeza: ['Meeza', 'ميزة'],
  wallet: ['Mobile wallet', 'محفظة إلكترونية'],
  mobile_wallet: ['Mobile wallet', 'محفظة إلكترونية'],
  payatfawry: ['Pay at Fawry', 'الدفع في فوري'],
  pay_at_fawry: ['Pay at Fawry', 'الدفع في فوري'],
  fawry: ['Fawry', 'فوري'],
  bank_transfer: ['Bank transfer', 'تحويل بنكي'],
  installments: ['Installments', 'تقسيط'],
};

const OTHER: Words = ['Other method', 'وسيلة أخرى'];

const norm = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
    : '';
const say = (words: Words, lang: Lang): string => (lang === 'ar' ? words[1] : words[0]);

export function paymentMethodLabel(value: unknown, lang: Lang): string {
  return say(METHOD[norm(value)] ?? OTHER, lang);
}

/**
 * A payment the merchant recorded by hand is stored under `cod`; its method says how the money really came in, so pass the
 * method where a payment row is shown: that word replaces "cash on delivery".
 */
export function paymentProviderLabel(value: unknown, lang: Lang, method?: unknown): string {
  if (norm(value) === 'cod' && ['cash', 'bank_transfer'].includes(norm(method)))
    return paymentMethodLabel(method, lang);
  return say(PROVIDER[norm(value)] ?? OTHER, lang);
}

/** One line for a document: "Paymob (Card)". The method is left out when it is unknown or says the same as the provider. */
export function paymentLine(
  payment: { provider?: string | null; method?: string | null },
  lang: Lang
): string {
  const provider = paymentProviderLabel(payment.provider, lang, payment.method);
  const known = METHOD[norm(payment.method)];
  const method = known ? say(known, lang) : null;
  return method && method !== provider ? `${provider} (${method})` : provider;
}
