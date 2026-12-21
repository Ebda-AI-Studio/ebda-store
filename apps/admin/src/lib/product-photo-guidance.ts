/** The upload hint carries the standard; this line says why it matters without promising optimisation. */
export function productPhotoGuidance(locale: string): string {
  return locale === 'ar'
    ? 'الصور الأخف بتفتح أسرع على الموبايل.'
    : 'Lighter images load faster on phones.';
}
