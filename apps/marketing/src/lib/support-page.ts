import { whatsappDisplay } from '@ebda/shared/brand';
import type { Locale } from './site';

/** The number inside a sentence: an isolate keeps "+20 …" left to right in Arabic text. */
const PHONE = `\u2066${whatsappDisplay()}\u2069`;

/**
 * The /support page (audit M-033). The promise is SITES-SUPPORT-WORDS-1222 (2026-12-22): write on WhatsApp or by email and a
 * person replies within one working day. Nothing answers visitors by itself, and no round-the-clock promise is made.
 */
export const SUPPORT_PAGE: Record<
  Locale,
  {
    title: string;
    desc: string;
    intro: string;
    hoursH: string;
    hoursP: string;
    flowH: string;
    flow: string[];
    reachH: string;
    reachP: string;
    reachWhatsapp: string;
    reachCta: string;
  }
> = {
  ar: {
    title: 'الدعم',
    desc: 'لو عندك سؤال أو مشكلة في ابدأ ستور أو ابدأ شات، دي طريقة الدعم عندنا. شخص بيقراها ويرد عليك خلال يوم عمل.',
    intro: 'لو عندك سؤال أو مشكلة في ابدأ ستور أو ابدأ شات، دي طريقة الدعم عندنا.',
    hoursH: 'إزاي تكلّمنا',
    hoursP: `كلّمنا على واتساب ${PHONE} أو ابعت لنا إيميل. وهيرد عليك شخص خلال يوم عمل.`,
    flowH: 'إزاي بنتعامل مع رسالتك',
    flow: [
      'تبعت رسالتك على واتساب أو الإيميل أو من صفحة التواصل.',
      'شخص بيقراها ويرد عليك خلال يوم عمل.',
      'لو محتاجين تفاصيل أكتر عشان نحلها، بنسألك.',
    ],
    reachH: 'كلّمنا',
    reachP: 'اكتب اسم متجرك والمشكلة بالتفصيل، وصورة للشاشة لو متاحة.',
    reachWhatsapp: 'كلّمنا على واتساب',
    reachCta: 'صفحة التواصل',
  },
  en: {
    title: 'Support',
    desc: 'If you have a question or a problem with Ebda Store or Ebda Chat, this is how support works. A person reads it and replies within one working day.',
    intro:
      'If you have a question or a problem with Ebda Store or Ebda Chat, this is how support works.',
    hoursH: 'How to reach us',
    hoursP: `Write to us on WhatsApp ${PHONE} or by email. A person replies within one working day.`,
    flowH: 'How we handle your message',
    flow: [
      'You send your message on WhatsApp, by email or from the contact page.',
      'A person reads it and replies within one working day.',
      'If we need more detail to fix it, we ask you.',
    ],
    reachH: 'Contact us',
    reachP: 'Include your store name and the problem in detail, with a screenshot if you have one.',
    reachWhatsapp: 'Message us on WhatsApp',
    reachCta: 'Contact page',
  },
};
