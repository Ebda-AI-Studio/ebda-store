/**
 * Which `/public/...` addresses in a storefront source are fetched without saying which shop is asking. The browser's
 * `/api/v1` relay gives the API no shop from the host, so the address must carry the shop id, or the call must send it
 * in a header. Pure: the caller reads the files.
 */

/** The shop id is a path segment, or the route looks a shop up and needs none. */
const PATH_NAMES_SHOP =
  /^(stores\/)?\$\{[^}]*(storeId|store\.id)[^}]*\}|^stores\/\$\{|^stores$|^store\/resolve/;
const SHOP_HEADER = /x-store-id|x-store-domain|storeHeaders/i;

/** The text of the `...fetch...(` call that directly holds position `at`; '' when the address is not inside one. */
function fetchCallAround(src: string, at: number): string {
  let depth = 0;
  let open = -1;
  for (let i = at - 1; i >= 0; i--) {
    if (src[i] === ')') depth++;
    else if (src[i] === '(' && depth-- === 0) {
      open = i;
      break;
    }
  }
  if (open < 0 || !/fetch\w*$/i.test(src.slice(Math.max(0, open - 40), open))) return '';
  depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

/** The addresses (path after `/public/`, up to the first query) that name no shop. */
export function fetchesWithoutShop(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/(?:\$\{API_URL\}|['"`]\/api\/v1)\/public\/([^`'"?]*)/g)) {
    const path = m[1]!;
    if (PATH_NAMES_SHOP.test(path)) continue;
    if (!SHOP_HEADER.test(fetchCallAround(src, m.index))) out.push(path);
  }
  return out;
}
