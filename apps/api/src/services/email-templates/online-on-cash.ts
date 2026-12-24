/**
 * Merchant warning: online money arrived on an order meant to be collected in cash (PAY-CHECK-BEFORE-RETRY-1222). The same
 * sentences go to the bell and the email. They name the order and what to do, and take no customer detail.
 */
import { escapeHtml } from './_util';

export const onlineOnCashNotice = {
  // the order is now paid: the courier must not collect
  paid_online_on_cash_order: {
    title: { en: 'A cash order was paid online', ar: 'طلب كاش اتدفع أونلاين' },
    message: {
      en: 'Order {number}: make sure no cash is collected from the customer. Open the order to check.',
      ar: 'الطلب {number}: اتأكد إن محدش هيحصّل كاش من العميل. افتح الطلب وراجع.',
    },
  },
  // the order is now paid and no courier is booked: the shop may deliver it itself
  paid_online_cash_chosen: {
    title: { en: 'A cash order was paid online', ar: 'طلب كاش اتدفع أونلاين' },
    message: {
      en: 'Order {number} was paid online after the shopper chose cash. Do not collect cash for it.',
      ar: 'الطلب {number}: اتدفع أونلاين بعد ما العميل اختار الكاش. متحصّلش كاش من العميل.',
    },
  },
  duplicate_capture: {
    title: { en: 'An order was paid twice', ar: 'طلب اتدفع مرتين' },
    message: {
      en: 'Order {number}: the customer paid twice. Open the order, check both payments, then give back only one.',
      ar: 'الطلب {number}: العميل دفع مرتين. افتح الطلب وراجع الدفعتين، وبعدين رجّعله واحدة بس.',
    },
  },
  // the money is held and the order stays a cash order
  late_capture_after_cash: {
    title: { en: 'A late online payment on a cash order', ar: 'دفع أونلاين متأخر على طلب كاش' },
    message: {
      // "only one" comes first: the bell cuts a long message after two lines
      en: 'Order {number}: do only one. Give the online payment back, or stop the cash collection. Open the order to check.',
      ar: 'الطلب {number}: اعمل واحدة بس. رجّع للعميل اللي دفعه أونلاين، أو وقّف تحصيل الكاش. افتح الطلب وراجع.',
    },
  },
  // PAY-CHECK-BROKEN-KEY-1222: the sentence Ahmad approved, with the order first and the reference to look up last
  unchecked_earlier_payment: {
    title: { en: 'An earlier payment was not checked', ar: 'دفعة سابقة متأكدناش منها' },
    message: {
      en: "Order {number}: We could not check an earlier payment for this order. Look in the payment company's dashboard before you ship or refund, then fix the connection. Payment reference: {reference}",
      ar: 'الطلب {number}: مقدرناش نتأكد من دفعة سابقة على الطلب ده. راجع لوحة مزوّد الدفع قبل ما تشحن أو ترجّع فلوس، وبعدين صلّح الربط معاه. مرجع الدفع: {reference}',
    },
  },
} as const;

export type OnlineOnCashKind = keyof typeof onlineOnCashNotice;

export const onlineOnCashMessage = (
  kind: OnlineOnCashKind,
  language: 'en' | 'ar',
  orderNumber: string,
  reference = ''
): string =>
  onlineOnCashNotice[kind].message[language]
    .replace('{number}', orderNumber)
    .replace('{reference}', reference);

export const onlineOnCashTemplate = {
  subject: (
    kind: OnlineOnCashKind,
    language: 'en' | 'ar',
    storeName: string,
    orderNumber: string
  ) => `${storeName}: ${onlineOnCashNotice[kind].title[language]} (${orderNumber})`,
  content: (
    kind: OnlineOnCashKind,
    language: 'en' | 'ar',
    orderNumber: string,
    orderUrl: string,
    reference = ''
  ) => {
    const dir = language === 'ar' ? ' dir="rtl"' : '';
    const open = language === 'ar' ? 'افتح الطلب' : 'Open the order';
    return `<p${dir}>${escapeHtml(onlineOnCashMessage(kind, language, orderNumber, reference))}</p>
<p${dir}><a href="${escapeHtml(orderUrl)}" class="button">${open}</a></p>`;
  },
};
