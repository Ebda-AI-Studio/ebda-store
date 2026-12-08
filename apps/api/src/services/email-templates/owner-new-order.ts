import { emailMoney, escapeHtml } from './_util';

export interface OwnerNewOrderData {
  orderNumber: string;
  /** The order total in minor units (piasters) and its currency. */
  total: number;
  currency: string;
  storeName: string;
  /** The admin page of this order. */
  orderUrl: string;
}

/**
 * "A new order came in", to the shop OWNER. It carries no shopper data: number, total, a button to the order.
 * The owner's own admin shows the rest after sign-in.
 */
export const ownerNewOrderTemplate = {
  subject: (d: OwnerNewOrderData, lang: 'ar' | 'en') =>
    lang === 'ar'
      ? `طلب جديد رقم ${d.orderNumber} بقيمة ${emailMoney(d.total, d.currency, 'ar')}`
      : `New order ${d.orderNumber}, ${emailMoney(d.total, d.currency, 'en')}`,
  content: (d: OwnerNewOrderData, lang: 'ar' | 'en') => {
    const ar = lang === 'ar';
    const total = emailMoney(d.total, d.currency, lang);
    return `
    <h2>${ar ? 'وصلك طلب جديد' : 'A new order came in'}</h2>
    <p>${
      ar
        ? `طلب رقم ${escapeHtml(d.orderNumber)} في ${escapeHtml(d.storeName)} بقيمة ${escapeHtml(total)}.`
        : `Order ${escapeHtml(d.orderNumber)} in ${escapeHtml(d.storeName)}, ${escapeHtml(total)}.`
    }</p>
    <p style="text-align: center; margin: 24px 0;">
      <a href="${escapeHtml(d.orderUrl)}" class="button">${ar ? 'افتح الطلب وأكّده' : 'Open and confirm the order'}</a>
    </p>
    <p style="font-size:12px;color:#94a3b8;">${
      ar
        ? 'بتوصلك الرسالة دي لأن "ابعتلي إيميل مع كل طلب جديد" شغّال. تقدر توقفه من إعدادات التوصيل والدفع.'
        : 'You get this because "Email me every new order" is on. You can turn it off in the delivery and checkout settings.'
    }</p>`;
  },
};
