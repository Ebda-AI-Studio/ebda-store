import StoreNotFound404 from '../../not-found';

export { generateMetadata } from '../../not-found';

/**
 * Product 404. Identical to the app-wide 404 (same status, same body): the app-wide page already wraps its store 404 in
 * WholesaleProductFallback, which shows a wholesale-only product to a signed-in approved buyer on a `/products/<slug>` URL.
 */
export default async function ProductNotFound() {
  return await StoreNotFound404();
}
