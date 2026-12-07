import type { Locale } from './site';

/**
 * Ebda Chat's inbox rebuilt in HTML: the conversation (ebda-whatsapp web/src/components/ChatPane.tsx) with the customer's order beside it (OrderPane.tsx).
 * Labels are the app's own strings (web/src/i18n.ts: assignedTo, agentReply, typeMessage, send, customerOrders, cod, orderStatus, confirmOrder, refuseOrder) and
 * the colours its tokens (web/src/styles.css). The conversation is an example and the page says so beside it. Left out on purpose: the app's icons and round badges.
 */
type Line = { from: 'in' | 'out'; by?: 'ai'; text: string; at: string };
const T = {
  ar: {
    label:
      'شاشة ابدأ شات: محادثة مع عميلة بتسأل عن خاتم وتطلبه، وجنبها طلبها في انتظار التأكيد. مثال للتوضيح.',
    customer: 'منى',
    assignee: 'مع: كريم',
    ai: 'رد المساعد الذكي',
    type: 'اكتب رسالة',
    send: 'إرسال',
    orders: 'طلبات العميل',
    number: '#1024',
    total: '<bdi dir="ltr">650</bdi> ج.م',
    meta: '1 منتج · الدفع عند الاستلام',
    status: 'في انتظار التأكيد',
    confirm: 'تأكيد الطلب',
    refuse: 'رفض',
    lines: [
      { from: 'in', text: 'لسه فيه الخاتم السادة مقاس 16؟', at: '11:20' },
      { from: 'out', by: 'ai', text: 'أيوه، الفضة مقاس 16 متوفر، وسعره 650 ج.م.', at: '11:20' },
      { from: 'in', text: 'تمام، طلبته من الموقع. ينفع يتغلّف هدية؟', at: '11:26' },
      { from: 'out', text: 'ينفع طبعًا يا منى. طلبك قدامي وهكتب ملحوظة للتغليف.', at: '11:28' },
    ] as Line[],
  },
  en: {
    label:
      'The Ebda Chat screen: a customer asks about a ring and orders it, with her order beside the conversation, awaiting confirmation. An example.',
    customer: 'Mona',
    assignee: 'Assigned to: Karim',
    ai: 'AI reply',
    type: 'Type a message',
    send: 'Send',
    orders: 'Customer orders',
    number: '#1024',
    total: 'EGP <bdi dir="ltr">650</bdi>',
    meta: '1 item · Cash on delivery',
    status: 'Awaiting confirmation',
    confirm: 'Confirm order',
    refuse: 'Refuse',
    lines: [
      { from: 'in', text: 'Do you still have the plain ring in size 16?', at: '11:20' },
      {
        from: 'out',
        by: 'ai',
        text: 'Yes, silver in size 16 is available. It is EGP 650.',
        at: '11:20',
      },
      { from: 'in', text: 'Great, I ordered it on the site. Can you gift-wrap it?', at: '11:26' },
      {
        from: 'out',
        text: 'Of course, Mona. I have your order here and I will add a note for the wrapping.',
        at: '11:28',
      },
    ] as Line[],
  },
} as const;

export function chatVisual(l: Locale): string {
  const t = T[l];
  const lines = t.lines
    .map(
      m =>
        `<div class="cv-msg cv-${m.from}"><p>${m.text}</p><p class="cv-meta">${m.by ? `<span>${t.ai}</span>` : ''}<bdi dir="ltr">${m.at}</bdi></p></div>`
    )
    .join('');
  return `<div class="cv" role="img" aria-label="${t.label}">
<div class="cv-chat"><div class="cv-head"><p>${t.customer}</p><p>${t.assignee}</p></div><div class="cv-thread">${lines}</div><div class="cv-write"><p>${t.type}</p><p>${t.send}</p></div></div>
<div class="cv-order"><p class="cv-h">${t.orders}</p><div class="cv-top"><p><bdi dir="ltr">${t.number}</bdi></p><p>${t.total}</p></div><p class="cv-sub">${t.meta}</p><p class="cv-status">${t.status}</p><div class="cv-do"><p>${t.confirm}</p><p>${t.refuse}</p></div></div></div>`;
}
