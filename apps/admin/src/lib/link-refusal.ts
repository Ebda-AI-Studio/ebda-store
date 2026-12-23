/**
 * The API refuses a bad link with "Invalid request data" and names the field only in `details`. This says which link it was, in the
 * reader's language (row 4278). Keys are the last part of the field path ("social.facebook" → "facebook").
 */
const NAMES: Record<string, { en: string; ar: string }> = {
  facebook: { en: 'Facebook', ar: 'فيسبوك' },
  facebookUrl: { en: 'Facebook', ar: 'فيسبوك' },
  instagram: { en: 'Instagram', ar: 'إنستجرام' },
  twitter: { en: 'X (Twitter)', ar: 'إكس (تويتر)' },
  tiktok: { en: 'TikTok', ar: 'تيك توك' },
  youtube: { en: 'YouTube', ar: 'يوتيوب' },
  youtubeUrl: { en: 'YouTube', ar: 'يوتيوب' },
  snapchat: { en: 'Snapchat', ar: 'سناب شات' },
  linkedin: { en: 'LinkedIn', ar: 'لينكد إن' },
  wikipedia: { en: 'Wikipedia', ar: 'ويكيبيديا' },
  wikidata: { en: 'Wikidata', ar: 'ويكي داتا' },
  customHref: { en: 'custom button', ar: 'الزرار المخصص' },
  link: { en: 'announcement bar', ar: 'شريط الإعلان' },
};

const LINK_REFUSAL = /link must be|invalid url/i;

/** The sentence naming the refused links, or null when anything else is wrong too. */
export function linkRefusal(
  details: Record<string, unknown> | undefined,
  locale: 'ar' | 'en'
): string | null {
  const fields = Object.entries(details ?? {}).filter(([, v]) => Array.isArray(v));
  if (!fields.length) return null;
  const names: string[] = [];
  for (const [path, messages] of fields) {
    // Hero slides and the steps block also have a `link`; only the announcement route sends the bare name.
    const last = path.split('.').pop() ?? '';
    const key = last === 'link' && path !== 'link' ? '' : last;
    const known = Object.prototype.hasOwnProperty.call(NAMES, key);
    if (!known || !(messages as unknown[]).every(m => LINK_REFUSAL.test(String(m)))) return null;
    names.push(NAMES[key][locale]);
  }
  const list = [...new Set(names)].join(locale === 'ar' ? '، ' : ', ');
  return locale === 'ar'
    ? `رابط ${list} مش مظبوط. اكتبه كامل وابدأه بـ https://.`
    : `The ${list} link is not a valid address. Write it in full, starting with https://.`;
}
