/**
 * Sanitize a `?returnTo=` querystring value against an open-redirect: only a
 * value that starts with `base` (the plain, in-app URL for this page) is
 * trusted; anything else falls back to `base`.
 *
 * `raw` MUST already be decoded exactly once — `useSearchParams().get()`
 * (URLSearchParams) does that itself. Product new/edit pages both used to
 * call `decodeURIComponent(raw)` here too, a SECOND decode of an
 * already-decoded string. A `returnTo` containing a literal `%` (e.g. a
 * product-list filter typed with `%` in a search term) either threw inside
 * the caller's try/catch (silently falling back to `base`) or, if it
 * happened to look like valid percent-encoding, misdecoded into a different
 * string that could still pass the `startsWith` guard. #670.
 */
export function sanitizeReturnTo(raw: string | null | undefined, base: string): string {
  if (!raw) return base;
  return raw.startsWith(base) ? raw : base;
}

/**
 * The products list a merchant returns to after saving a product, opened where that product can be
 * seen. The list shows Active products unless `?status=` says otherwise, so a product saved as a
 * draft (or archived) would come back to a list without it: its own status is added, unless the
 * list already shows it (the same status, or All). An active product leaves the list view as it is.
 */
export function returnToShowing(
  returnTo: string,
  productStatus: string | null | undefined
): string {
  if (productStatus !== 'draft' && productStatus !== 'archived') return returnTo;
  const q = returnTo.indexOf('?');
  const path = q === -1 ? returnTo : returnTo.slice(0, q);
  if (!/\/products\/?$/.test(path)) return returnTo;
  const params = new URLSearchParams(q === -1 ? '' : returnTo.slice(q + 1));
  const shown = params.get('status');
  if (shown === productStatus || shown === 'all') return returnTo;
  params.set('status', productStatus);
  params.delete('page');
  return `${path}?${params.toString()}`;
}
