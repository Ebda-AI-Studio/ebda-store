import type { ContactFormCopy } from './contact-form-copy';

// Apart from the words, so the client-side form never pulls the two-language copy into the browser.
/** One line of the error box: the field's name, then what is wrong with it. */
export const errorLine = (
  f: ContactFormCopy,
  field: keyof ContactFormCopy['fieldNames'],
  error: keyof ContactFormCopy['errors']
): string => `${f.fieldNames[field]}: ${f.errors[error]}`;
