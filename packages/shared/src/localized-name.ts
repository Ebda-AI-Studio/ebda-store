/**
 * The name to show a reader: their language first, the other one when that is empty. Every mail and message that names a
 * product goes through here.
 */
export function localizedName(
  name: string | null | undefined,
  nameAr: string | null | undefined,
  ar: boolean
): string {
  const en = name?.trim() ?? '';
  const arabic = nameAr?.trim() ?? '';
  return ar ? arabic || en : en || arabic;
}
