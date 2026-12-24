/**
 * Merchant notice: a shopper closed their own account (ERASE-NOTICE-1221). The two sentences are Ahmad's approved wording and are the
 * same in the bell and the email. Nothing here may say WHO it was: no name, contact, id or order number, so the template takes none.
 */
export const customerSelfErasedNotice = {
  title: {
    en: 'A customer deleted their account',
    ar: 'عميل مسح حسابه',
  },
  message: {
    en: 'A customer deleted their account. Their personal data was erased, and their orders were kept without a name for your accounts.',
    ar: 'عميل مسح حسابه. بياناته الشخصية اتمسحت، وطلباته اتحفظت من غير اسم للحسابات.',
  },
} as const;

export const customerSelfErasedTemplate = {
  subject: {
    en: (storeName: string) => `${storeName}: ${customerSelfErasedNotice.title.en}`,
    ar: (storeName: string) => `${storeName}: ${customerSelfErasedNotice.title.ar}`,
  },
  en: () => `<p>${customerSelfErasedNotice.message.en}</p>`,
  ar: () => `<p dir="rtl">${customerSelfErasedNotice.message.ar}</p>`,
};
