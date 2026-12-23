/**
 * Merchant notifications for the subscription lifecycle (SP5 task 3): the bell
 * (socket notification) plus a durable email. Always called AFTER the DB
 * transaction committed; a notification failure never fails billing.
 */
import { awardGrantsAfterPayment } from './grants.service';
import { withStore } from '@ebda/database';
import { config } from '../../config';
import logger from '../../lib/logger';
import { EmailService } from '../email.service';
import { socketService } from '../socket.service';
import { featureService } from '../feature.service';
import { sendAlert } from '../alerts.service';
import { emailMoney } from '../email-templates/_util';
import { ADDON_CATALOG } from './addon-catalog';
import { bustStoreCaches } from '../store.service';
import { reconcileStoreAccess } from './account.service';
import { instapayDetails } from './account.service';
import { supportContact } from './manual-config';
import { emitEbdaConversion } from '../ebda-ads-emit';
import {
  purchaseEventId,
  billingPaymentNumber,
  EBDA_BILLING_BARCODE_SHAPE,
  localizedReviewNote,
} from '@ebda/shared';
import { ensureEmailBarcode } from '../barcode-image.service';
import type { EmailBarcode } from '../email-templates/_barcode';
import { notReceivedText } from '../email-templates/subscription-billing';
import { resolveBillingProviderName } from './index';

/** Resolving the provider throws exactly when no card can be charged (BILLING_PROVIDER=none, or unset in production). */
function cardBillingOff(): boolean {
  try {
    resolveBillingProviderName();
    return false;
  } catch {
    return true;
  }
}

export type BillingEffect =
  | { kind: 'plan_changed'; storeId: string }
  /** An add-on / AI pack term was granted: drop the store's cached feature map. */
  | { kind: 'addon_granted'; storeId: string }
  /** Money was taken for an add-on we cannot deliver: alert and refund it (compensating action). */
  | { kind: 'addon_unapplied'; storeId: string; billingEventId: string }
  /** Tell the owner about an add-on renewal: heads-up before the charge, or why it was NOT charged (ADDON-RENEW-1). */
  | {
      kind: 'addon_notice';
      storeId: string;
      sku: string;
      reason:
        | 'renewal_upcoming'
        | 'price_changed'
        | 'now_included'
        | 'disabled'
        | 'renewal_declined'
        | 'no_card'
        | 'renew_via_instapay';
      endsAt: Date;
      amountMinor: number;
    }
  /** Money was recorded: lift an `unpaid` suspension, re-apply the store allowance. */
  | { kind: 'payment_recorded'; storeId: string }
  /**
   * A subscription payment succeeded (card checkout/upgrade/trial-end charge, or a manual
   * InstaPay approval). Feeds Ebda's own ads funnel; the Inngest function decides whether it
   * is the store's FIRST paid payment.
   */
  | { kind: 'subscription_paid'; storeId: string; billingEventId: string }
  /** The daily job suspended an unpaid InstaPay store (`applied` = this run did it). */
  | { kind: 'store_suspended'; storeId: string; applied: boolean }
  /** Ruling BILL-NOTICE-1: an InstaPay payment went overdue; the store is paused at `suspendAt`. */
  | { kind: 'grace_started'; storeId: string; suspendAt: Date }
  /** Ruling BILL-NOTICE-1: one day (or less) of grace left before the store is paused. */
  | { kind: 'grace_ending'; storeId: string; suspendAt: Date }
  | {
      kind: 'payment_failed';
      storeId: string;
      amountMinor: number;
      attempt: number;
      nextRetryAt: Date;
      planCode: string;
    }
  /** The super-admin approved an InstaPay payment (audit #11). */
  | {
      kind: 'payment_confirmed';
      storeId: string;
      planCode: string;
      periodEnd: Date;
      /** The ledger row of this payment: its hashed id is the receipt's scannable number. */
      billingEventId?: string;
      /** They had cancelled: the plan still ends with the paid period, or this payment removed the cancellation. */
      cancellation?: 'stays' | 'removed';
    }
  /**
   * The super-admin rejected an InstaPay payment, with the reason; `openUntil` = the store stays open until then, `last` = a
   * further receipt no longer delays the pause; `planEnds` = the merchant had cancelled, and the plan ended now or ends then.
   */
  | {
      kind: 'payment_rejected';
      storeId: string;
      note: string;
      openUntil?: Date | null;
      last?: boolean;
      planEnds?: 'now' | Date;
    }
  /** INSTAPAY-AUTO-1: an automatically confirmed payment was marked "not received"; the store has a 48 h grace. */
  | { kind: 'instapay_not_received'; storeId: string; graceUntil: Date; billingEventId?: string }
  /** A billing suspension was lifted: the store is back. */
  | { kind: 'store_restored'; storeId: string; reason: 'unpaid' | 'over_store_limit' }
  | {
      kind: 'downgraded';
      storeId: string;
      reason: 'dunning' | 'canceled' | 'no_payment_method' | 'trial_ended' | 'payment_reversed';
    };

async function storeContext(storeId: string) {
  return withStore(storeId, async tx => {
    const store = await tx.store.findUnique({
      where: { id: storeId },
      select: {
        name: true,
        slug: true,
        domain: true,
        settings: true,
        ownerId: true,
        owner: { select: { email: true } },
      },
    });
    if (!store) return null;
    const sub = await tx.storeSubscription.findUnique({
      where: { storeId },
      select: { planCode: true },
    });
    const plans = await tx.plan.findMany({ select: { code: true, nameEn: true, nameAr: true } });
    return { store, planCode: sub?.planCode ?? 'free', plans };
  });
}

export async function runBillingEffects(effects: BillingEffect[]): Promise<void> {
  for (const effect of effects) {
    // These two carry the reopening of a store that paid (PAY-REOPENS-NOW-1222): a failure is tried again here, then told to us.
    const tries = effect.kind === 'payment_recorded' || effect.kind === 'plan_changed' ? 3 : 1;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        await runOne(effect);
        break;
      } catch (err) {
        logger.warn({ err, kind: effect.kind, storeId: effect.storeId }, '[billing] effect failed');
        if (attempt === tries && tries > 1)
          await sendAlert({
            level: 'p1',
            source: 'billing.reopen',
            throttleBy: effect.storeId,
            title: 'A store paid or changed plan and may still be closed',
            body: `Store ${effect.storeId}: its access could not be updated after ${tries} tries. Check the store and reopen it if its bill is paid.`,
          }).catch(() => undefined);
      }
    }
  }
}

/**
 * Like `runBillingEffects` for ONE effect, but says whether it was delivered (BILL-NOTICE-3 outbox): `false` = it threw
 * (logged), so the caller must not mark the notice sent. An effect with nothing to send (store gone) counts as delivered.
 */
export async function deliverBillingEffect(effect: BillingEffect): Promise<boolean> {
  try {
    await runOne(effect);
    return true;
  } catch (err) {
    logger.warn({ err, kind: effect.kind, storeId: effect.storeId }, '[billing] effect failed');
    return false;
  }
}

function addonNoticeCopy(
  reason: Extract<BillingEffect, { kind: 'addon_notice' }>['reason'],
  lang: 'en' | 'ar',
  v: { name: string; date: string; amount: string }
): { title: string; body: string } {
  const en = {
    renewal_upcoming: [
      `${v.name} renews on ${v.date}`,
      `${v.amount} will be charged to your saved card on ${v.date} for another 30 days of ${v.name}. To stop it, open Add-ons and press Stop renewing before then.`,
    ],
    renewal_declined: [
      `${v.name} was not renewed`,
      `The renewal payment did not go through, so ${v.name} ends on ${v.date}. You can buy it again from Add-ons.`,
    ],
    price_changed: [
      `${v.name} was not renewed: the price changed`,
      `The price of ${v.name} is no longer the one you agreed to, so we did not charge you. It ends on ${v.date}. Buy it again from Add-ons to accept the new price.`,
    ],
    now_included: [
      `${v.name} is now included in your plan`,
      `Your plan already includes ${v.name}, so we did not charge a renewal. You keep the feature.`,
    ],
    disabled: [
      `${v.name} was not renewed`,
      `${v.name} was switched off for your store by Ebda Store support, so we did not charge a renewal. Contact support if this is a mistake.`,
    ],
    no_card: [
      `${v.name} was not renewed: no saved card`,
      `There is no saved card on your store, so ${v.name} ends on ${v.date}. Save a card in Billing and buy it again from Add-ons.`,
    ],
    renew_via_instapay: [
      `${v.name} ends on ${v.date}`,
      `You paid for ${v.name} by InstaPay, which cannot renew by itself. To keep it, open Add-ons before ${v.date} and pay by InstaPay again. Ebda Store confirms the new transfer and the days are added after your current term.`,
    ],
  } as const;
  const ar = {
    renewal_upcoming: [
      `${v.name} بتتجدد يوم ${v.date}`,
      `هيتخصم ${v.amount} من الكارت المحفوظ يوم ${v.date} مقابل 30 يوم تانيين من ${v.name}. لو مش عايز تتجدد، افتح الإضافات واضغط وقّف التجديد قبل الميعاد ده.`,
    ],
    renewal_declined: [
      `${v.name} ماتجددتش`,
      `دفعة التجديد معداتش، فـ ${v.name} هتخلص يوم ${v.date}. تقدر تشتريها تاني من الإضافات.`,
    ],
    price_changed: [
      `${v.name} ماتجددتش: السعر اتغير`,
      `سعر ${v.name} بقى مختلف عن اللي وافقت عليه، فمخصمناش منك حاجة. هتخلص يوم ${v.date}. اشتريها تاني من الإضافات لو موافق على السعر الجديد.`,
    ],
    now_included: [
      `${v.name} بقت موجودة في باقتك`,
      `باقتك بقت فيها ${v.name}، فمخصمناش تجديد. والميزة فضلت معاك.`,
    ],
    disabled: [
      `${v.name} ماتجددتش`,
      `دعم ابدأ ستور قفل ${v.name} لمتجرك، فمخصمناش تجديد. كلّم الدعم لو ده حصل بالغلط.`,
    ],
    no_card: [
      `${v.name} ماتجددتش: مفيش كارت محفوظ`,
      `مفيش كارت محفوظ على متجرك، فـ ${v.name} هتخلص يوم ${v.date}. احفظ كارت من الفوترة واشتريها تاني من الإضافات.`,
    ],
    renew_via_instapay: [
      `${v.name} هتخلص يوم ${v.date}`,
      `دفعت ثمن ${v.name} بإنستاباي، وإنستاباي مبيتجددش لوحده. عشان تكمّل، افتح الإضافات قبل ${v.date} وادفع بإنستاباي تاني. ابدأ ستور بيأكد التحويل الجديد والأيام بتتضاف بعد المدة الحالية.`,
    ],
  } as const;
  const [title, body] = (lang === 'ar' ? ar : en)[reason];
  return { title, body };
}

async function runOne(effect: BillingEffect): Promise<void> {
  if (effect.kind === 'addon_granted') {
    // A grant AND a refund: the entitlement changed, so every layer drops at once (feature map, then the public
    // store payload that lists the store's features; the latter has its own TTL).
    await featureService.invalidateCache(effect.storeId);
    const ctx = await storeContext(effect.storeId);
    if (ctx) await bustStoreCaches(effect.storeId, ctx.store.slug, ctx.store.domain);
    return;
  }
  if (effect.kind === 'addon_unapplied') {
    void sendAlert({
      level: 'p1',
      title: 'Add-on paid but not deliverable: refunding',
      body: `billing_events ${effect.billingEventId} (store ${effect.storeId}) could not be delivered (unknown add-on, or a support override is on). A refund was attempted.`,
    }).catch(() => undefined);
    // Lazy import: subscription-billing imports this module.
    const { refundCharge } = await import('./subscription-billing.service.js');
    try {
      await refundCharge({ eventId: effect.billingEventId });
    } catch (err) {
      // An InstaPay payment cannot be refunded through the card gateway: staff hand the money back outside it.
      void sendAlert({
        level: 'p1',
        title: 'Add-on paid but not deliverable: refund by hand',
        body: `billing_events ${effect.billingEventId} (store ${effect.storeId}) could not be refunded automatically (${(err as Error).message}). If it was paid by InstaPay, send the money back outside the gateway.`,
      }).catch(() => undefined);
    }
    return;
  }
  const ctx = await storeContext(effect.storeId);
  if (!ctx) return;
  const { store } = ctx;
  if (effect.kind === 'addon_notice') {
    const lang: 'en' | 'ar' =
      (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'en'
        ? 'en'
        : 'ar';
    const item = ADDON_CATALOG[effect.sku];
    const name = item ? (lang === 'ar' ? item.nameAr : item.nameEn) : effect.sku;
    const date = effect.endsAt.toISOString().slice(0, 10);
    const amount = emailMoney(effect.amountMinor, 'EGP', lang);
    const url = `${config.adminUrl ?? ''}/stores/${effect.storeId}/billing/addons`;
    const copy = addonNoticeCopy(effect.reason, lang, { name, date, amount });
    socketService.notifyStore(effect.storeId, {
      type: 'billing_addon_notice',
      title: copy.title,
      message: copy.body,
      data: { storeId: effect.storeId, url },
      createdAt: new Date(),
    });
    if (store.owner?.email)
      await EmailService.sendAddonNotice(effect.storeId, store.owner.email, copy, url, lang);
    return;
  }
  if (effect.kind === 'subscription_paid') {
    // FOUNDING-1: founding-20 + referral free months (idempotent, never throws)
    await awardGrantsAfterPayment(effect.storeId);
    await emitEbdaConversion({
      name: 'Purchase',
      eventId: purchaseEventId(effect.billingEventId),
      userId: store.ownerId,
      storeId: effect.storeId,
      billingEventId: effect.billingEventId,
    });
    return;
  }
  if (effect.kind === 'plan_changed' || effect.kind === 'downgraded') {
    await featureService.invalidateCache(effect.storeId);
    await bustStoreCaches(effect.storeId, store.slug, store.domain);
  }
  // Any plan or payment change can move the owner's store allowance (a Business
  // lapse suspends the extra stores; a payment lifts an unpaid suspension).
  if (
    effect.kind === 'plan_changed' ||
    effect.kind === 'downgraded' ||
    effect.kind === 'payment_recorded'
  ) {
    await reconcileStoreAccess(effect.storeId);
  }
  if (effect.kind === 'plan_changed' || effect.kind === 'payment_recorded') return;

  const lang: 'en' | 'ar' =
    (store.settings as { defaultLanguage?: string } | null)?.defaultLanguage === 'ar' ? 'ar' : 'en';
  const url = `/stores/${effect.storeId}/billing`;
  const planRow = ctx.plans.find(
    p =>
      p.code ===
      (effect.kind === 'payment_failed' || effect.kind === 'payment_confirmed'
        ? effect.planCode
        : ctx.planCode)
  );
  const planName = planRow ? (lang === 'ar' ? planRow.nameAr : planRow.nameEn) : '';

  if (effect.kind === 'instapay_not_received') {
    const graceOn = effect.graceUntil.toISOString().slice(0, 16).replace('T', ' ');
    socketService.notifyStore(effect.storeId, {
      type: 'billing_instapay_not_received',
      title: lang === 'ar' ? 'الدفع ما وصلش' : 'Your payment did not arrive',
      message: notReceivedText(graceOn, lang, cardBillingOff()),
      data: { storeId: effect.storeId, url, graceUntil: effect.graceUntil.toISOString() },
      createdAt: new Date(),
    });
    if (store.owner?.email) {
      await EmailService.sendSubscriptionBillingNotice(
        effect.storeId,
        {
          kind: 'instapay_not_received',
          to: store.owner.email,
          storeName: store.name,
          planName,
          amountMinor: 0,
          billingUrl: `${config.adminUrl ?? ''}${url}`,
          graceUntil: graceOn,
          cardsOff: cardBillingOff(),
          whatsappUrl: supportContact(store.name).whatsappUrl,
          supportEmail: supportContact(store.name).email,
        },
        lang
      );
    }
    return;
  }

  if (
    effect.kind === 'payment_confirmed' ||
    effect.kind === 'payment_rejected' ||
    effect.kind === 'store_restored'
  ) {
    const until =
      effect.kind === 'payment_confirmed' ? effect.periodEnd.toISOString().slice(0, 10) : '';
    const openDay =
      effect.kind === 'payment_rejected' ? effect.openUntil?.toISOString().slice(0, 10) : undefined;
    const lastTime = effect.kind === 'payment_rejected' && effect.last;
    const planEnds = effect.kind === 'payment_rejected' ? effect.planEnds : undefined;
    const endDay = planEnds instanceof Date ? planEnds.toISOString().slice(0, 10) : '';
    const ending =
      lang === 'ar'
        ? endDay
          ? ` إنت لغيت اشتراكك، فباقتك هتخلص يوم ${endDay}.`
          : ' إنت كنت لغيت اشتراكك، فباقتك خلصت دلوقتي ومتجرك مش بيستقبل طلبات جديدة.'
        : endDay
          ? ` You cancelled your subscription, so your plan ends on ${endDay}.`
          : ' You had cancelled your subscription, so your plan has ended now and your store is not taking new orders.';
    const openUntil = planEnds
      ? ending
      : !openDay
        ? ''
        : lang === 'ar'
          ? ` متجرك هيفضل مفتوح لحد يوم ${openDay}.${lastTime ? ' ده تاني إيصال منقدرش نقبله، فلو بعت إيصال تاني مش هيأجل وقف المتجر.' : ''}`
          : ` Your store stays open until ${openDay}.${lastTime ? ' This was the second receipt we could not accept, so another one does not delay the pause.' : ''}`;
    const cancellation = effect.kind === 'payment_confirmed' ? effect.cancellation : undefined;
    const afterPaid = !cancellation
      ? ''
      : cancellation === 'stays'
        ? lang === 'ar'
          ? ' إنت لغيت اشتراكك، فباقتك هتخلص في اليوم ده.'
          : ' You cancelled your subscription, so your plan ends on that day.'
        : lang === 'ar'
          ? ' الإلغاء اتشال، وباقتك مكملة.'
          : ' Your cancellation is removed and your plan goes on.';
    const copy =
      effect.kind === 'payment_confirmed'
        ? {
            type: 'billing_payment_confirmed',
            title: lang === 'ar' ? 'تم تأكيد دفعتك' : 'Your payment is confirmed',
            message:
              lang === 'ar'
                ? `باقة ${planName} مدفوعة حتى ${until}.${afterPaid} شكرًا لك.`
                : `${planName} is paid until ${until}.${afterPaid} Thank you.`,
          }
        : effect.kind === 'payment_rejected'
          ? {
              type: 'billing_payment_rejected',
              title:
                lang === 'ar'
                  ? 'لم نقبل إيصال التحويل'
                  : 'We could not accept your transfer receipt',
              message:
                lang === 'ar'
                  ? `السبب: ${localizedReviewNote(effect.note, lang)}. افتح صفحة الاشتراك وارفع الإيصال الصحيح.${openUntil}`
                  : `Reason: ${localizedReviewNote(effect.note, lang)}. Open billing and upload the right receipt.${openUntil}`,
            }
          : {
              type: 'billing_store_restored',
              title: lang === 'ar' ? 'متجرك رجع يشتغل' : 'Your store is back',
              message:
                lang === 'ar'
                  ? 'واجهة المتجر متاحة للعملاء من جديد وتستقبل الطلبات.'
                  : 'Your storefront is open to shoppers again and takes orders.',
            };
    socketService.notifyStore(effect.storeId, {
      type: copy.type,
      title: copy.title,
      message: copy.message,
      data: { storeId: effect.storeId, url },
      createdAt: new Date(),
    });
    // The receipt barcode (palm, Ebda's own billing shape): ready or not, the notice goes out.
    let barcode: EmailBarcode | null = null;
    let paymentNumber: string | undefined;
    if (effect.kind === 'payment_confirmed' && effect.billingEventId) {
      paymentNumber = billingPaymentNumber(effect.billingEventId);
      barcode = await ensureEmailBarcode({
        storeId: effect.storeId,
        kind: 'billing',
        number: paymentNumber,
        shape: EBDA_BILLING_BARCODE_SHAPE,
      }).catch(() => null);
    }
    if (store.owner?.email) {
      await EmailService.sendSubscriptionBillingNotice(
        effect.storeId,
        {
          kind: effect.kind,
          to: store.owner.email,
          storeName: store.name,
          planName,
          amountMinor: 0,
          billingUrl: `${config.adminUrl ?? ''}${url}`,
          paidUntil: until || undefined,
          afterPaid: afterPaid || undefined,
          reason:
            effect.kind === 'payment_rejected'
              ? `${localizedReviewNote(effect.note, lang)}${openUntil && `.${openUntil}`}`
              : undefined,
          barcode,
          paymentNumber,
          whatsappUrl: supportContact(store.name).whatsappUrl,
          supportEmail: supportContact(store.name).email,
        },
        lang
      );
    }
    return;
  }

  if (effect.kind === 'grace_started' || effect.kind === 'grace_ending') {
    const suspendOn = effect.suspendAt.toISOString().slice(0, 10);
    const starting = effect.kind === 'grace_started';
    socketService.notifyStore(effect.storeId, {
      type: starting ? 'billing_grace_started' : 'billing_grace_ending',
      title:
        lang === 'ar'
          ? starting
            ? 'دفعتك متأخرة'
            : 'متجرك هيتوقف بكرة'
          : starting
            ? 'Your payment is overdue'
            : 'Your store pauses tomorrow',
      message:
        lang === 'ar'
          ? `هنوقف متجرك في ${suspendOn} لو الدفعة ما اتسجلتش. ادفع دلوقتي.`
          : `We will pause your store on ${suspendOn} unless the payment is recorded. Pay now.`,
      data: { storeId: effect.storeId, url, suspendOn },
      createdAt: new Date(),
    });
    if (store.owner?.email) {
      const ip = await instapayDetails(effect.storeId);
      await EmailService.sendSubscriptionBillingNotice(
        effect.storeId,
        {
          kind: effect.kind,
          to: store.owner.email,
          storeName: store.name,
          planName,
          amountMinor: ip?.amountMinor ?? 0,
          vat: ip?.vat ?? null,
          billingUrl: `${config.adminUrl ?? ''}${url}`,
          suspendOn,
          method: 'instapay',
          instapayHandle: ip?.handle ?? null,
          paymentReference: ip?.reference ?? null,
          whatsappUrl: supportContact(store.name).whatsappUrl,
          supportEmail: supportContact(store.name).email,
        },
        lang
      );
    }
    return;
  }

  if (effect.kind === 'store_suspended') {
    if (!effect.applied) return;
    socketService.notifyStore(effect.storeId, {
      type: 'billing_store_suspended',
      title: lang === 'ar' ? 'تم إيقاف متجرك مؤقتًا' : 'Your store is paused',
      message:
        lang === 'ar'
          ? 'لم نستلم الدفعة. ادفع لإعادة المتجر فورًا.'
          : 'We have not received the payment. Pay to bring the store back at once.',
      data: { storeId: effect.storeId, url },
      createdAt: new Date(),
    });
    if (store.owner?.email) {
      const ip = await instapayDetails(effect.storeId);
      await EmailService.sendSubscriptionBillingNotice(
        effect.storeId,
        {
          kind: 'store_suspended',
          to: store.owner.email,
          storeName: store.name,
          planName,
          amountMinor: ip?.amountMinor ?? 0,
          vat: ip?.vat ?? null,
          billingUrl: `${config.adminUrl ?? ''}${url}`,
          method: 'instapay',
          instapayHandle: ip?.handle ?? null,
          paymentReference: ip?.reference ?? null,
          whatsappUrl: supportContact(store.name).whatsappUrl,
          supportEmail: supportContact(store.name).email,
        },
        lang
      );
    }
    return;
  }

  if (effect.kind === 'payment_failed') {
    const retryOn = effect.nextRetryAt.toISOString().slice(0, 10);
    socketService.notifyStore(effect.storeId, {
      type: 'billing_payment_failed',
      title: lang === 'ar' ? 'تعذّر تجديد الاشتراك' : 'Subscription payment failed',
      message:
        lang === 'ar'
          ? `سنعيد المحاولة في ${retryOn}. حدّث وسيلة الدفع.`
          : `We will retry on ${retryOn}. Update your payment method.`,
      data: { storeId: effect.storeId, url, retryOn },
      createdAt: new Date(),
    });
    if (store.owner?.email) {
      await EmailService.sendSubscriptionBillingNotice(
        effect.storeId,
        {
          kind: 'payment_failed',
          to: store.owner.email,
          storeName: store.name,
          planName,
          amountMinor: effect.amountMinor,
          retryOn,
          billingUrl: `${config.adminUrl ?? ''}${url}`,
        },
        lang
      );
    }
    return;
  }

  // downgraded
  socketService.notifyStore(effect.storeId, {
    type: 'billing_downgraded',
    // A canceled store takes NO new orders (plan-limit `SUBSCRIPTION_REQUIRED`): say so
    // (audit #1 / B2) — never "Free plan limits apply", which promised orders.
    title: lang === 'ar' ? 'الطلبات الجديدة متوقفة' : 'New orders are paused',
    message:
      lang === 'ar'
        ? 'اشتراكك انتهى، فالمتجر مش هيستقبل طلبات جديدة. بياناتك محفوظة. اختار باقة وادفع عشان يرجع يشتغل.'
        : 'Your subscription ended, so the store takes no new orders. Your data is kept. Choose a plan and pay to bring it back.',
    data: { storeId: effect.storeId, url, reason: effect.reason },
    createdAt: new Date(),
  });
  if (store.owner?.email && effect.reason !== 'canceled') {
    await EmailService.sendSubscriptionBillingNotice(
      effect.storeId,
      {
        kind: 'downgraded',
        to: store.owner.email,
        storeName: store.name,
        planName,
        amountMinor: 0,
        billingUrl: `${config.adminUrl ?? ''}${url}`,
      },
      lang
    );
  }
}
