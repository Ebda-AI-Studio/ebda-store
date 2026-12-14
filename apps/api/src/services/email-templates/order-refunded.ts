import { escapeHtml, emailMoney } from './_util';
import type { OrderRefundEmailData } from '../email.service';

const toWallet = (d: OrderRefundEmailData) => Math.min(d.walletAmount ?? 0, d.refundAmount);
const outside = (d: OrderRefundEmailData) => d.refundAmount - toWallet(d);
/** the provider is named only when money really went through it */
const viaProvider = (d: OrderRefundEmailData) =>
  !d.paidByShop && !d.cashOnDelivery && outside(d) > 0;
/** A cash-on-delivery order has no provider: the store records the refund and the cash goes back through the store or the courier. */
const cod = (d: OrderRefundEmailData) => d.cashOnDelivery === true && outside(d) > 0;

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
          ? `recorded by the store. You paid cash on delivery, so no payment provider
      is involved: the store (or the courier) returns the cash to you directly. If you have
      not received it, reply to this email.`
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
          ? ` إنت دفعت كاش عند الاستلام، فمفيش شركة دفع في الموضوع: المتجر (أو المندوب)
      هيرجّعلك الفلوس كاش مباشرة. لو لسه ماوصلتش، رُد على الرسالة دي.`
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
