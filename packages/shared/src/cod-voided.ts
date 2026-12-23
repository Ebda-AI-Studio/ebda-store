/** An order is voided for COD when its only COD attempt is cancelled or expired.
 * Other providers do not count, and a live COD retry is not voided.
 */
export function voidedCodPayment<T extends { provider: string; status: string }>(
  payments: readonly T[]
): T | undefined {
  const cod = payments.filter(p => p.provider === 'cod');
  return cod.length === 1 && (cod[0].status === 'cancelled' || cod[0].status === 'expired')
    ? cod[0]
    : undefined;
}

/** The order itself is cancelled or refunded: it cannot be opened again. */
const COD_VOIDED_MESSAGE = {
  messageAr: 'الطلب ده متلغي أو فلوسه رجعت. اعمل طلب جديد.',
  messageEn: 'This order is cancelled or refunded. Make a new order.',
};

/** 409 PAYMENT_CHANGED: the merchant answered "how did the money come in?" on a page that is no longer current. */
export const PAYMENT_CHANGED_MESSAGE = {
  messageAr: 'طريقة دفع الأوردر اتغيرت. حدّث الصفحة وجرّب تاني.',
  messageEn: "This order's payment changed. Reload the page and try again.",
};

/** The order is still open and can be cancelled; only its cash payment ended. */
const COD_CLOSED_MESSAGE = {
  messageAr:
    'الدفع عند الاستلام اتقفل على الطلب ده. ابعت «رابط الدفع»، أو ألغي الطلب واعمل طلب جديد.',
  messageEn:
    'Cash on delivery is closed on this order. Send a payment link, or cancel the order and make a new one.',
};

/** A delivered order cannot be cancelled, so its sentence does not offer it. */
const COD_CLOSED_DELIVERED_MESSAGE = {
  messageAr: 'الدفع عند الاستلام اتقفل على الطلب ده. ابعت «رابط الدفع».',
  messageEn: 'Cash on delivery is closed on this order. Send a payment link.',
};

/** One sentence for the refused orders: an open one outranks a closed one, a delivered one outranks the other open ones. */
export function codVoidedMessage(orderStatuses: readonly string[]) {
  const open = orderStatuses.filter(s => s !== 'cancelled' && s !== 'refunded');
  if (open.length === 0) return COD_VOIDED_MESSAGE;
  return open.includes('delivered') ? COD_CLOSED_DELIVERED_MESSAGE : COD_CLOSED_MESSAGE;
}

/** The Arabic of the sentence the server sent, for a client that was handed only the English. */
export function codVoidedArabic(messageEn?: string) {
  return (
    [COD_CLOSED_MESSAGE, COD_CLOSED_DELIVERED_MESSAGE].find(m => m.messageEn === messageEn) ??
    COD_VOIDED_MESSAGE
  ).messageAr;
}

/**
 * Which flagged statement lines get a sentence on the page. A cancel leaves the cash payment waiting, so an ordinary
 * cancelled order arrives as `order_closed`, not `order_voided`. `order_refunded` is already paid back.
 */
export function showsCodStatementLine(reason: string) {
  return reason === 'order_voided' || reason === 'order_closed';
}

/**
 * One flagged statement line. An order paid another way means the customer paid twice. A cancelled order may have had its
 * goods put back although the customer holds them, so that one also asks for a stock check.
 */
export function codVoidedStatementLine(
  orderNumber: string,
  arabic: boolean,
  order: {
    orderStatus?: string;
    paymentStatus?: string;
    hasRefund?: boolean;
    paidOtherwise?: boolean;
  } = {}
) {
  const state = order.paymentStatus ?? 'unpaid';
  // recorded as paid with no other payment taken: the courier's cash may be that same money, paid once
  if (state === 'paid' && !order.hasRefund && !order.paidOtherwise) {
    return arabic
      ? `طلب ${orderNumber}: شركة الشحن حصّلت كاش، والطلب ده متسجل إنه مدفوع قبل كده. شوف العميل دفع مرتين ولا لأ، واستلم البضاعة ولا لأ، قبل ما ترجّع أي فلوس.`
      : `Order ${orderNumber}: the courier collected cash, and this order was already recorded as paid. Check whether the customer paid twice, and whether they got the goods, before you give any money back.`;
  }
  if (state === 'paid' && !order.hasRefund) {
    return arabic
      ? `طلب ${orderNumber}: شركة الشحن حصّلت كاش، والطلب ده مدفوع قبل كده. رجّع للعميل الكاش ده.`
      : `Order ${orderNumber}: the courier collected cash, but this order was already paid. Give the customer this cash back.`;
  }
  // a refund or a bank dispute: the data cannot tell what the customer is still owed, so ask for a check
  if (state !== 'unpaid' && state !== 'failed') {
    return arabic
      ? `طلب ${orderNumber}: شركة الشحن حصّلت كاش، والطلب ده عليه استرداد أو اعتراض من البنك قبل كده. قارن اللي العميل دفعه باللي رجع له قبل ما ترجّع أي فلوس.`
      : `Order ${orderNumber}: the courier collected cash, but this order already has a refund or a bank dispute. Compare what the customer paid with what they got back before you give any money back.`;
  }
  const line = arabic
    ? `طلب ${orderNumber}: اتحصّل كاش والطلب مبقاش يقبل كاش. لو العميل مستلمش البضاعة، رجّع له فلوسه. لو استلمها، سيب الطلب زي ما هو ومتعملش طلب جديد: الفلوس متسجلة من كشف شركة الشحن، والطلب هيفضل ظاهر إنه غير مدفوع.`
    : `Order ${orderNumber}: cash was collected, but this order no longer takes cash. If the customer didn't get the goods, refund them. If they did, leave this order as it is and don't make a new one: the cash is already recorded from the courier's statement, and the order will still show as unpaid.`;
  if (order.orderStatus !== 'cancelled') return line;
  return `${line} ${arabic ? 'راجع عدد المخزون.' : 'Check the stock count.'}`;
}

// No full stop at the end: the reconciliation adds one.
export const COD_VOIDED_CASH_ALERT =
  'Cash collected on an order that no longer takes cash. Check whether the customer got the goods and what they paid before you give money back';
export const COD_VOIDED_CASH_ALERT_AR =
  'اتحصّل كاش على طلب مبقاش يقبل كاش. شوف العميل استلم البضاعة ولا لأ، ودفع إيه، قبل ما ترجّع أي فلوس';
