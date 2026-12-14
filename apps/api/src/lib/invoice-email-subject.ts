/** The subject of the invoice mail, in the language of the mail. The assistant's confirmation card shows the same text. */
export const invoiceEmailSubject = (orderNumber: string, language: 'en' | 'ar'): string =>
  language === 'ar' ? `فاتورة الطلب ${orderNumber}` : `Invoice ${orderNumber}`;
