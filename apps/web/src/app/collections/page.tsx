import { permanentRedirect } from 'next/navigation';
import { getStoreOrNotFound } from '../../lib/store-resolver';
import { localizedRedirectUrl } from '../../lib/slug-redirect';
import { collectionTarget } from '../../lib/shopify-old-urls';

// The old Shopify `/collections` list: one permanent hop to the whole catalogue.
export default async function OldCollectionsPage(): Promise<never> {
  const store = await getStoreOrNotFound();
  permanentRedirect(await localizedRedirectUrl(store, collectionTarget('all', null)));
}
