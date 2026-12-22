import { escapeHtml } from './_util';

export interface StoreContactMessageData {
  name: string;
  email: string;
  subject: string;
  message: string;
}

const COPY = {
  en: {
    subject: 'Contact Form',
    title: 'New Contact Form Submission',
    from: 'From',
    about: 'Subject',
    reply: 'You can reply directly to this email to respond to the sender.',
  },
  ar: {
    subject: 'رسالة من صفحة التواصل',
    title: 'وصلتك رسالة من صفحة التواصل',
    from: 'من',
    about: 'الموضوع',
    reply: 'رد على الإيميل ده على طول وردك هيوصل للي بعت الرسالة.',
  },
};

/** A shopper's storefront contact message, to the SHOP, in the shop's language. */
export const storeContactMessageTemplate = {
  subject: (subjectLine: string, lang: 'ar' | 'en') => `${COPY[lang].subject}: ${subjectLine}`,
  content: (d: StoreContactMessageData, lang: 'ar' | 'en') => {
    const c = COPY[lang];
    return `
      <h2>${c.title}</h2>
      <p><strong>${c.from}:</strong> <bdi>${escapeHtml(d.name)}</bdi> (<bdi dir="ltr">${escapeHtml(d.email)}</bdi>)</p>
      <p><strong>${c.about}:</strong> <bdi>${escapeHtml(d.subject)}</bdi></p>
      <div style="background: #f9f9f9; padding: 16px; border-radius: 4px; margin: 16px 0; white-space: pre-wrap;"><bdi>${escapeHtml(
        d.message
      )}</bdi></div>
      <p style="font-size: 14px; color: #666;">${c.reply}</p>
    `;
  },
};
