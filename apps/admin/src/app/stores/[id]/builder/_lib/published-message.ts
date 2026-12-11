/**
 * What the editor says after a publish. "Your store shows the new page" is true only while the shop
 * is open; a closed (or suspended) shop shows it once it is opened. An unknown status claims nothing.
 */
export function publishedMessageKey(
  storeStatus: string | null | undefined
): 'published' | 'publishedClosed' {
  return storeStatus === 'active' ? 'published' : 'publishedClosed';
}
