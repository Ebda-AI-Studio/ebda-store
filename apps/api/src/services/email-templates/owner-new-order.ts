import { emailMoney, escapeHtml } from './_util';

export interface OwnerNewOrderData {
  orderNumber: string;
  /** The order total in minor units (piasters) and its currency. */
  total: number;
  currency: string;
  storeName: string;
  /** The admin page of this order. */
  orderUrl: string;
  /** An InstaPay order whose transfer is not confirmed yet: the text says so, never "paid". */
  awaitingPayment?: boolean;
}

/**
 * "A new order came in", to the shop OWNER. It carries no shopper data: number, total, a button to the order.
 * The owner's own admin shows the rest after sign-in. An InstaPay order that is not paid yet says it is not paid yet.
 */
export const ownerNewOrderTemplate = {
  subject: (d: OwnerNewOrderData, lang: 'ar' | 'en') =>
    lang === 'ar'
      ? `${d.awaitingPayment ? 'طلب جديد مستني الدفع' : 'طلب جديد'} رقم ${d.orderNumber} بقيمة ${emailMoney(d.total, d.currency, 'ar')}`
      : `${d.awaitingPayment ? 'New order waiting for payment' : 'New order'} ${d.orderNumber}, ${emailMoney(d.total, d.currency, 'en')}`,
  content: (d: OwnerNewOrderData, lang: 'ar' | 'en') => {
    const ar = lang === 'ar';
    const total = emailMoney(d.total, d.currency, lang);
    const waiting = d.awaitingPayment === true;
    return `
    <h2>${ar ? (waiting ? 'وصلك طلب جديد مستني الدفع' : 'وصلك طلب جديد') : waiting ? 'A new order is waiting for payment' : 'A new order came in'}</h2>
    <p>${
      ar
        ? `طلب رقم ${escapeHtml(d.orderNumber)} في ${escapeHtml(d.storeName)} بقيمة ${escapeHtml(total)}.`
        : `Order ${escapeHtml(d.orderNumber)} in ${escapeHtml(d.storeName)}, ${escapeHtml(total)}.`
    }</p>${
      waiting
        ? `
    <p>${
      ar
        ? 'الدفع بإنستاباي لسه مستني التأكيد. راجع التحويل في الطلب قبل ما تجهّزه.'
        : 'The InstaPay payment is not confirmed yet. Check the transfer in the order before you prepare it.'
    }</p>`
        : ''
    }
    <p style="text-align: center; margin: 24px 0;">
      <a href="${escapeHtml(d.orderUrl)}" class="button">${ar ? (waiting ? 'افتح الطلب وراجع الدفع' : 'افتح الطلب وأكّده') : waiting ? 'Open the order and check the payment' : 'Open and confirm the order'}</a>
    </p>
    <p style="font-size:12px;color:#64748b;">${
      ar
        ? 'بتوصلك الرسالة دي لأن "ابعتلي إيميل مع كل طلب جديد" شغّال. تقدر توقفه من لوحة التحكم: الشحن والتوصيل، وبعدها وقت التوصيل.'
        : 'You get this because "Email me every new order" is on. You can turn it off in your dashboard: Shipping and delivery, then Delivery times.'
    }</p>`;
  },
};
