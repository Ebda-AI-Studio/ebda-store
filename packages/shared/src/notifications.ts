// Communication Hub — Notification Types and Templates

import { localizedName } from './localized-name';
import { moneyInMessage } from './region';
import { countText, ITEMS } from './utils/plural';

// ─── Channels ────────────────────────────────────────────────────────────────

export type NotificationChannel = 'whatsapp' | 'sms' | 'push';

// ─── Events ──────────────────────────────────────────────────────────────────

export type NotificationEvent =
  | 'order_confirmed'
  | 'payment_success'
  | 'order_shipped'
  | 'order_delivered'
  | 'order_cancelled'
  | 'refund_processed'
  | 'cart_abandoned_step1'
  | 'cart_abandoned_step2'
  | 'cart_abandoned_step3'
  | 'back_in_stock';

// ─── Notification Data ────────────────────────────────────────────────────────

/**
 * An amount for a customer message. Never a bare number: a number does not say whether it is piastres or pounds (an order of
 * 180 EGP was texted as "18000.00"). The template prints it as text with its currency, in the message's language.
 */
interface MessageMoney {
  /** MINOR units (piastres), exactly as stored. */
  minor: number;
  /** Currency of `minor`; default the region's. */
  currency?: string | null;
}

export interface NotificationData {
  customerName: string;
  customerPhone?: string;
  /**
   * The ONE shopper a promotional message (abandoned-cart steps, back-in-stock) addresses. Its push goes only to that
   * shopper's own subscriptions; without it a promotional push is not sent (it is never broadcast to the store).
   */
  customerId?: string;
  orderNumber: string;
  total?: MessageMoney;
  trackingNumber?: string;
  reason?: string;
  amount?: MessageMoney;
  storeId: string;
  storeName: string;
  storeNameAr?: string | null;
  cartUrl?: string;
  cartTotal?: MessageMoney;
  cartItemCount?: number;
  couponCode?: string;
  productName?: string;
  /** The product's Arabic name; an Arabic message prefers it (`localizedName`). */
  productNameAr?: string | null;
  productUrl?: string;
  /**
   * Per-recipient idempotency suffix for events with no order number
   * (back_in_stock). The SMS idempotency key falls back to `orderNumber`.
   *
   * There is deliberately no consent field here: promotional SMS consent is
   * read by the dispatcher from `sms_marketing_consents` for the recipient's
   * phone (issue 206), never trusted from the caller.
   */
  dedupeKey?: string;
  /**
   * The shopper's stored locale ('en' | 'ar'): the order's `locale` (their choice at checkout).
   * Senders with no stored locale (wishlist back-in-stock, web abandoned carts) omit it, and the
   * dispatcher falls back to the store's default language, then the region default (ar).
   */
  locale?: string | null;
}

// ─── SMS Templates ────────────────────────────────────────────────────────────

export interface SmsTemplate {
  en: string;
  ar: string;
}

export const SMS_TEMPLATES: Record<NotificationEvent, SmsTemplate> = {
  order_confirmed: {
    en: 'Hi {name}, your order #{number} has been confirmed. Total: {total}. Thank you for shopping with us!',
    ar: 'أهلاً {name}، طلبك رقم #{number} اتأكد. الإجمالي: {total}. شكراً إنك اشتريت من عندنا!',
  },
  payment_success: {
    en: 'Hi {name}, payment of {amount} for order #{number} was successful. Thank you!',
    ar: 'أهلاً {name}، استلمنا دفعتك {amount} للطلب #{number}. شكراً!',
  },
  order_shipped: {
    en: 'Hi {name}, your order #{number} has been shipped. Track your package with: {tracking}',
    ar: 'أهلاً {name}، طلبك رقم #{number} اتشحن. تابع شحنتك برقم: {tracking}',
  },
  order_delivered: {
    en: 'Hi {name}, your order #{number} has been delivered. We hope you enjoy your purchase!',
    ar: 'أهلاً {name}، طلبك رقم #{number} اتسلّم. نتمنى يعجبك!',
  },
  order_cancelled: {
    en: 'Hi {name}, your order #{number} has been cancelled. Reason: {reason}. Contact us for support.',
    ar: 'أهلاً {name}، طلبك رقم #{number} اتلغى. السبب: {reason}. كلّمنا لو محتاج مساعدة.',
  },
  refund_processed: {
    en: 'Hi {name}, a refund of {amount} for order #{number} has been processed. It may take 5-10 business days.',
    ar: 'أهلاً {name}، رجعنالك {amount} من الطلب رقم #{number}. ممكن ياخد 5–10 أيام عمل.',
  },
  cart_abandoned_step1: {
    en: 'Hi {name}, you left {cartItems} ({cartTotal}) in your cart at {storeName}. Complete your order: {cartUrl}',
    ar: 'أهلاً {name}، سيبت {cartItems} ({cartTotal}) في سلتك في {storeName}. كمّل طلبك: {cartUrl}',
  },
  cart_abandoned_step2: {
    en: 'Hi {name}, your items are still waiting! Complete your order now: {cartUrl}',
    ar: 'أهلاً {name}، منتجاتك لسه مستنياك! كمّل طلبك دلوقتي: {cartUrl}',
  },
  cart_abandoned_step3: {
    en: '{name}, last chance! {couponCode} Complete your order: {cartUrl}',
    ar: '{name}، آخر فرصة! {couponCode} كمّل طلبك: {cartUrl}',
  },
  back_in_stock: {
    en: 'Hi {name}, great news! "{productName}" is back in stock at {storeName}. Shop now: {productUrl}',
    ar: 'أهلاً {name}، خبر حلو! رجّعنا "{productName}" في {storeName}. اطلب دلوقتي: {productUrl}',
  },
};

/** Drops the sentence that names a fact the sender does not have ("Reason: ."). */
function withoutEmptySentence(template: string, key: 'tracking' | 'reason', value?: string) {
  return value?.trim() ? template : template.replace(new RegExp(` [^.]*\\{${key}\\}\\.?`), '');
}

/**
 * Fills a template. `{cartItems}` is the counted noun in the template's language (never
 * "1 عناصر"); `locale` picks it (default ar, the Egyptian region default).
 */
export function renderSmsTemplate(
  template: string,
  data: NotificationData,
  locale: 'en' | 'ar' = 'ar'
): string {
  const money = (m: MessageMoney | undefined) =>
    m ? moneyInMessage(m.minor, m.currency, locale) : '';
  const known = withoutEmptySentence(
    withoutEmptySentence(template, 'tracking', data.trackingNumber),
    'reason',
    data.reason
  );
  return known
    .replace(
      '{cartItems}',
      data.cartItemCount !== undefined ? countText(locale, data.cartItemCount, ITEMS) : ''
    )
    .replace('{name}', data.customerName || (locale === 'ar' ? 'عميلنا العزيز' : 'Valued Customer'))
    .replace('{number}', data.orderNumber)
    .replace('{total}', money(data.total))
    .replace('{tracking}', data.trackingNumber ?? '')
    .replace('{reason}', data.reason ?? '')
    .replace('{amount}', money(data.amount))
    .replace('{cartUrl}', data.cartUrl ?? '')
    .replace('{cartTotal}', money(data.cartTotal))
    .replace('{cartItemCount}', data.cartItemCount !== undefined ? String(data.cartItemCount) : '')
    .replace('{couponCode}', data.couponCode ? `${data.couponCode}` : '')
    .replace('{storeName}', localizedName(data.storeName, data.storeNameAr, locale === 'ar'))
    .replace('{productName}', localizedName(data.productName, data.productNameAr, locale === 'ar'))
    .replace('{productUrl}', data.productUrl ?? '');
}

// ─── Push Templates ───────────────────────────────────────────────────────────

export interface PushTemplate {
  title: { en: string; ar: string };
  body: { en: string; ar: string };
}

export const PUSH_TEMPLATES: Record<NotificationEvent, PushTemplate> = {
  order_confirmed: {
    title: {
      en: 'Order Confirmed',
      ar: 'طلبك اتأكد',
    },
    body: {
      en: 'Hi {name}, your order #{number} has been confirmed. Total: {total}.',
      ar: 'أهلاً {name}، طلبك رقم #{number} اتأكد. الإجمالي: {total}.',
    },
  },
  payment_success: {
    title: {
      en: 'Payment Successful',
      ar: 'الدفع وصلنا',
    },
    body: {
      en: 'Payment of {amount} for order #{number} was received successfully.',
      ar: 'استلمنا دفعتك {amount} للطلب رقم #{number}.',
    },
  },
  order_shipped: {
    title: {
      en: 'Order Shipped',
      ar: 'طلبك اتشحن',
    },
    body: {
      en: 'Your order #{number} is on its way. Tracking: {tracking}.',
      ar: 'طلبك رقم #{number} في الطريق ليك. رقم التتبع: {tracking}.',
    },
  },
  order_delivered: {
    title: {
      en: 'Order Delivered',
      ar: 'طلبك اتسلّم',
    },
    body: {
      en: 'Hi {name}, your order #{number} has been delivered. Enjoy!',
      ar: 'أهلاً {name}، طلبك رقم #{number} اتسلّم. نتمنى يعجبك!',
    },
  },
  order_cancelled: {
    title: {
      en: 'Order Cancelled',
      ar: 'طلبك اتلغى',
    },
    body: {
      en: 'Your order #{number} has been cancelled. Reason: {reason}.',
      ar: 'طلبك رقم #{number} اتلغى. السبب: {reason}.',
    },
  },
  refund_processed: {
    title: {
      en: 'Refund Processed',
      ar: 'رجعنالك فلوسك',
    },
    body: {
      en: 'A refund of {amount} for order #{number} has been processed.',
      ar: 'رجعنالك {amount} من الطلب رقم #{number}.',
    },
  },
  cart_abandoned_step1: {
    title: {
      en: 'You left something behind!',
      ar: 'سيبت حاجة في السلة!',
    },
    body: {
      en: 'Hi {name}, you have {cartItems} worth {cartTotal} waiting in your cart.',
      ar: 'أهلاً {name}، في سلتك {cartItems} بقيمة {cartTotal}.',
    },
  },
  cart_abandoned_step2: {
    title: {
      en: 'Your cart is waiting for you',
      ar: 'سلتك مستنياك',
    },
    body: {
      en: 'Hi {name}, your items are still in your cart. Complete your order before they sell out!',
      ar: 'أهلاً {name}، منتجاتك لسه في سلتك. كمّل طلبك قبل ما الكمية تخلص!',
    },
  },
  cart_abandoned_step3: {
    title: {
      en: 'Last chance — complete your order!',
      ar: 'آخر فرصة — كمّل طلبك!',
    },
    body: {
      en: '{name}, your cart is about to expire. Use {couponCode} to save on your order.',
      ar: '{name}، سلتك قربت تخلص. استخدم {couponCode} ووفّر في طلبك.',
    },
  },
  back_in_stock: {
    title: {
      en: 'Back in Stock!',
      ar: 'رجّعنا المنتج تاني!',
    },
    body: {
      en: 'Hi {name}, "{productName}" is now available again at {storeName}.',
      ar: 'أهلاً {name}، رجّعنا "{productName}" تاني في {storeName}.',
    },
  },
};
