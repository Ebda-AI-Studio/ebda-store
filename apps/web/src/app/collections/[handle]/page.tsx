import { permanentRedirect } from 'next/navigation';
import { getStoreOrNotFound } from '../../../lib/store-resolver';
import { decodeRouteParam } from '../../../lib/route-params';
import { fetchSlugRedirect, localizedRedirectUrl } from '../../../lib/slug-redirect';
import { collectionTarget } from '../../../lib/shopify-old-urls';

// An old Shopify `/collections/<handle>` link: ONE permanent hop to the category the import made from it (or the same handle).
export default async function OldCollectionPage({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<never> {
  const handle = decodeRouteParam((await params).handle);
  const store = await getStoreOrNotFound();
  const slug = await fetchSlugRedirect(store, 'category', handle);
  permanentRedirect(await localizedRedirectUrl(store, collectionTarget(handle, slug)));
}
