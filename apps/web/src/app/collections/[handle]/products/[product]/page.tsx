import { permanentRedirect } from 'next/navigation';
import { getStoreOrNotFound } from '../../../../../lib/store-resolver';
import { decodeRouteParam } from '../../../../../lib/route-params';
import { fetchSlugRedirect, localizedRedirectUrl } from '../../../../../lib/slug-redirect';
import { productTarget } from '../../../../../lib/shopify-old-urls';

// An old Shopify `/collections/<handle>/products/<product>` link: ONE permanent hop to the product.
export default async function OldCollectionProductPage({
  params,
}: {
  params: Promise<{ handle: string; product: string }>;
}): Promise<never> {
  const product = decodeRouteParam((await params).product);
  const store = await getStoreOrNotFound();
  const slug = await fetchSlugRedirect(store, 'product', product);
  permanentRedirect(await localizedRedirectUrl(store, productTarget(product, slug)));
}
