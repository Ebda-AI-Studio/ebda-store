// NAMES-AR-WHOLE-1223: inside Arabic text the company and product names are Arabic («ابدأ ستوديو للذكاء الاصطناعي», «ابدأ ستور», «ابدأ شات»).
// Allowed in English: web addresses, code, the English half of a two-language value, and other companies' products.
const NAME = /\bEbda(?:[ \u00a0]+(?:AI Studio|Store|Chat))?\b|\bAI Studio\b/g;
// Code spans are stripped in guides only: in source files a backtick string is shown text.
const CODE_SPAN = /`[^`]*`/g;
// An English brand name can also arrive through a template slot: `فريق ${BRAND.product.nameEn}`. It counts as the name itself.
const SLOT =
  /\$\{\s*(?:BRAND(?:\.\w+)*\.(?:name|nameEn|shortNameEn|legalNameEn)|(?:STORE|STUDIO)_EN)\s*\}/g;
const ALLOWED: RegExp[] = [
  /\]\([^)]*\)/g, // link target
  /https?:\/\/\S+/g, // web address
  /\b(?:en|[a-z]+En)\s*:\s*(['"])(?:(?!\1).)*\1/g, // English field
  /\b(?:x-ebda|ebda)[-_.][\w.-]+/gi, // header, host and file names
  /· \$\{BRAND\.product\.nameEn\} policy update/g, // the English half of a two-language e-mail subject
];
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0;
/** A name is in Arabic text when the text around it is mostly Arabic; an English sentence that quotes Arabic example words is not. */
const inArabic = (s: string) => {
  const rest = s.replace(NAME, ' ').replace(/\$\{[^}]*\}/g, ' ');
  return count(rest, /[\u0621-\u064A]/g) > count(rest, /[A-Za-z]/g);
};

/** Line numbers (from 1) with an English name in Arabic text. `prose`: an Arabic guide, every line outside a code block is Arabic text. */
export function englishNames(text: string, prose: boolean): number[] {
  const found: number[] = [];
  let fence = false;
  text.split('\n').forEach((line, i) => {
    if (line.trimStart().startsWith('```')) fence = !fence;
    if (fence || (!prose && /^\s*(\/\/|\/\*|\*\s)/.test(line))) return;
    const shown = ALLOWED.reduce(
      (s, re) => s.replace(re, ' '),
      prose ? line.replace(CODE_SPAN, ' ') : line.replace(/\s\/\/ .*$/, '')
    );
    // In code only the quoted texts are shown to a user, each judged on its own.
    const parts = prose ? [shown] : (shown.match(/(['"`])(?:\\.|(?!\1).)*\1/g) ?? []);
    if (parts.some(p => (count(p, NAME) || count(p, SLOT)) && (prose || inArabic(p))))
      found.push(i + 1);
  });
  return found;
}

/** The company name is always written in full (NAME-AR-FINAL-1223). The registered name and «للتسعير» are other names. */
export const SHORT_COMPANY_NAME =
  /ابدأ\s+(?:AI\s+Studio|(?:ستوديو|استوديو)(?!\s+(?:للذكاء الاصطناعي|لتكنولوجيا المعلومات|للتسعير)))|ابدأ\s+استوديو\s+للذكاء/g;
