/** A demo link opens only over https: anything else (javascript:, http:, a malformed value) is not shown. */
export function httpsOnly(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}
