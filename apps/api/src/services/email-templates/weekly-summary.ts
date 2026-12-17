import { escapeHtml } from './_util';

export interface WeeklySummaryData {
  storeName: string;
  /** Orders PLACED in the last 7 days; orders DELIVERED in the last 7 days (whenever they were placed); orders waiting for the merchant now. Independent counts. */
  orders: number;
  delivered: number;
  waiting: number;
  currency: string;
  /** The store's home in the admin, where the same numbers are on the dashboard. */
  dashboardUrl: string;
  /** The signed one-click unsubscribe link; the sender refuses to send without it. */
  unsubscribeUrl: string;
}

/**
 * The weekly summary to the shop OWNER: how the shop did in the last 7 days, in three numbers (no claim that they equal a dashboard tile). Egyptian
 * Arabic (no gender: the owner's is not known) or English per the store language. One button, to the dashboard.
 */
export const weeklySummaryTemplate = {
  subject: (d: WeeklySummaryData, lang: 'ar' | 'en') =>
    lang === 'ar'
      ? `ملخص أسبوعك في ${d.storeName}: ${d.orders} طلب`
      : `Your week in ${d.storeName}: ${d.orders} orders`,
  content: (d: WeeklySummaryData, lang: 'ar' | 'en') => {
    const ar = lang === 'ar';
    const rows: Array<[string, string]> = [
      // two independent facts: placed in the window, and delivered in the window (an order placed last week can be delivered this week)
      [ar ? 'طلبات اتعملت الأسبوع ده' : 'Orders placed this week', String(d.orders)],
      [ar ? 'طلبات اتوصّلت الأسبوع ده' : 'Orders delivered this week', String(d.delivered)],
      [ar ? 'طلبات مستنياك' : 'Orders waiting for you', String(d.waiting)],
    ];
    const table = rows
      .map(
        ([k, v]) =>
          `<tr><td style="padding:6px 0;">${escapeHtml(k)}</td><td style="padding:6px 0;text-align:end;font-weight:600;">${escapeHtml(v)}</td></tr>`
      )
      .join('');
    return `
    <h2>${ar ? `أسبوعك في ${escapeHtml(d.storeName)}` : `Your week in ${escapeHtml(d.storeName)}`}</h2>
    <p>${ar ? 'ملخص آخر 7 أيام في متجرك. التفاصيل كاملة في لوحة التحكم.' : 'A summary of the last 7 days in your store. The full detail is in your dashboard.'}</p>
    <table style="width:100%;border-collapse:collapse;">${table}</table>
    <p style="text-align: center; margin: 24px 0;">
      <a href="${escapeHtml(d.dashboardUrl)}" class="button">${ar ? 'افتح لوحة التحكم' : 'Open your dashboard'}</a>
    </p>
    <p style="font-size:12px;color:#94a3b8;">${
      ar
        ? `بتوصلك الرسالة دي مرة كل أسبوع لأن عندك متجر على ابدأ ستور. <a href="${escapeHtml(d.unsubscribeUrl)}">إلغاء الاشتراك في الملخص الأسبوعي</a>`
        : `You get this once a week because you have a store on Ebda Store. <a href="${escapeHtml(d.unsubscribeUrl)}">Unsubscribe from the weekly summary</a>`
    }</p>`;
  },
};
