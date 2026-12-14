import { escapeHtml, emailMoney } from './_util';
import type { OrderRefundEmailData } from '../email.service';

const toWallet = (d: OrderRefundEmailData) => Math.min(d.walletAmount ?? 0, d.refundAmount);
const outside = (d: OrderRefundEmailData) => d.refundAmount - toWallet(d);
/** the provider is named only when money really went through it */
const viaProvider = (d: OrderRefundEmailData) =>
  !d.paidByShop && (d.refundHow === undefined || d.refundHow === 'provider') && outside(d) > 0;
/**
 * The wording follows HOW THE REFUND WAS GIVEN (the refund's own method), never what the order was paid with: a cash-on-delivery order
 * refunded by bank transfer must not say "no card or bank is involved". `refundHow` is set only when the store itself returned the money
 * (cash, bank / InstaPay) or the method is not known for an order that never had a provider (cash on delivery).
 */
const recorded = (d: OrderRefundEmailData) =>
  outside(d) > 0 && (d.refundHow === 'cash' || d.refundHow === 'bank' || d.refundHow === 'unknown');
const how = (d: OrderRefundEmailData, lang: 'en' | 'ar'): string => {
  const en = {
    cash: 'recorded by the store. The store (or the courier) returns the cash to you directly. If you have not received it, reply to this email.',
    bank: 'recorded by the store. The store sends it to your bank account or InstaPay. If you have not received it, reply to this email.',
    unknown: 'recorded by the store. The shop will contact you about how you get it back.',
  };
  const ar = {
    cash: ' المتجر (أو المندوب) هيرجّعلك الفلوس كاش مباشرة. لو لسه ماوصلتش، رُد على الرسالة دي.',
    bank: ' المتجر هيحوّلها على حسابك البنكي أو إنستاباي. لو لسه ماوصلتش، رُد على الرسالة دي.',
    unknown: ' المتجر هيتواصل معاك يتفق معاك إزاي هتاخد فلوسك.',
  };
  const k = d.refundHow as 'cash' | 'bank' | 'unknown';
  return lang === 'en' ? en[k] : ar[k];
};
const cod = recorded;

export const orderRefundedTemplate = {
  subject: {
    en: (d: OrderRefundEmailData) =>
      cod(d)
        ? `Refund recorded — Order #${d.orderNumber}`
        : `Refund Requested — Order #${d.orderNumber}`,
    ar: (d: OrderRefundEmailData) =>
      cod(d)
        ? `اتسجّل استرداد طلبك — طلب رقم ${d.orderNumber}`
        : `رجعنالك فلوسك — طلب رقم ${d.orderNumber}`,
  },

  en: (d: OrderRefundEmailData) => `
    <h2>${cod(d) ? 'Your refund has been recorded' : 'Your refund has been requested'}</h2>
    <p>Hi ${escapeHtml(d.customerName)},</p>
    <p>
      A refund of <strong>${emailMoney(d.refundAmount, d.currency, 'en')}</strong>
      for order <strong>#${escapeHtml(d.orderNumber)}</strong> has been ${
        cod(d)
          ? how(d, 'en')
          : viaProvider(d)
            ? `submitted to the
      payment provider. The amount will appear on your original payment method within
      5–10 business days, depending on the provider and your bank.`
            : 'recorded by the store.'
      }
    </p>
    ${
      toWallet(d) > 0
        ? `<p>${emailMoney(toWallet(d), d.currency, 'en')} of it went to your wallet in this store${
            outside(d) > 0 ? ` and ${emailMoney(outside(d), d.currency, 'en')} outside it` : ''
          }.</p>`
        : ''
    }

    ${
      d.reason
        ? `<div class="address-box"><strong>Reason</strong><br>${escapeHtml(d.reason)}</div>`
        : ''
    }

    <table class="order-table">
      <tbody>
        <tr>
          <td>Order Total</td>
          <td style="text-align: end;">${emailMoney(d.orderTotal, d.currency, 'en')}</td>
        </tr>
        <tr class="total-row">
          <td>Refunded</td>
          <td style="text-align: end;">-${emailMoney(d.refundAmount, d.currency, 'en')}</td>
        </tr>
      </tbody>
    </table>

    <p style="margin-top: 1.5rem;">If you have any questions, just reply to this email.</p>
  `,

  ar: (d: OrderRefundEmailData) => `
    <h2>${cod(d) ? 'اتسجّل استرداد طلبك' : 'رجعنالك مبلغ طلبك'}</h2>
    <p>أهلاً ${escapeHtml(d.customerName)}،</p>
    <p>
      ${cod(d) ? 'اتسجّل في المتجر استرداد' : 'رجعنالك'} <strong>${emailMoney(d.refundAmount, d.currency, 'ar')}</strong>
      للطلب رقم <strong>${escapeHtml(d.orderNumber)}</strong>.${
        cod(d)
          ? how(d, 'ar')
          : viaProvider(d)
            ? ` المبلغ هيظهر في طريقة الدفع
      الأصلية خلال 5–10 أيام عمل حسب بنكك.`
            : ''
      }
    </p>
    ${
      toWallet(d) > 0
        ? `<p>منهم ${emailMoney(toWallet(d), d.currency, 'ar')} رجعوا لمحفظتك في المتجر${
            outside(d) > 0 ? `، و${emailMoney(outside(d), d.currency, 'ar')} برّه المحفظة` : ''
          }.</p>`
        : ''
    }

    ${
      d.reason
        ? `<div class="address-box"><strong>السبب</strong><br>${escapeHtml(d.reason)}</div>`
        : ''
    }

    <table class="order-table">
      <tbody>
        <tr>
          <td>إجمالي الطلب</td>
          <td style="text-align: end;">${emailMoney(d.orderTotal, d.currency, 'ar')}</td>
        </tr>
        <tr class="total-row">
          <td>المبلغ المسترد</td>
          <td style="text-align: end;">-${emailMoney(d.refundAmount, d.currency, 'ar')}</td>
        </tr>
      </tbody>
    </table>

    <p style="margin-top: 1.5rem;">لو عندك أي سؤال، رُد على الرسالة دي.</p>
  `,
};
