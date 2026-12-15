import { emailMoney, escapeHtml } from './_util';

export interface WeeklySummaryData {
  storeName: string;
  /** Orders placed in the last 7 days / delivered in them / waiting for the merchant now. */
  orders: number;
  delivered: number;
  waiting: number;
  /** Piastres the courier still holds for delivered cash orders; `null` = not known (the line is left out, never "0"). */
  cashWithCourier: number | null;
  currency: string;
  /** The store's home in the admin, where the same numbers are on the dashboard. */
  dashboardUrl: string;
  /** The signed one-click unsubscribe link; the sender refuses to send without it. */
  unsubscribeUrl: string;
}

/**
 * The weekly summary to the shop OWNER: how the shop did in the last 7 days, in four numbers that are the dashboard's own. Egyptian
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
      [ar ? 'طلبات الأسبوع ده' : 'Orders this week', String(d.orders)],
      [ar ? 'اتوصّلت' : 'Delivered', String(d.delivered)],
      ...(d.cashWithCourier !== null
        ? ([
            [
              ar ? 'كاش لسه مع شركة الشحن' : 'Cash still with the courier',
              emailMoney(d.cashWithCourier, d.currency, lang),
            ],
          ] as Array<[string, string]>)
        : []),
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
    <p>${ar ? 'دي الأرقام نفسها اللي في لوحة التحكم، عن آخر 7 أيام.' : 'These are the same numbers as your dashboard, for the last 7 days.'}</p>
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
