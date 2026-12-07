import { notFound, permanentRedirect } from 'next/navigation';
import { getStoreOrNotFound } from '../../../lib/store-resolver';
import { localizedRedirectUrl } from '../../../lib/slug-redirect';
import { policyTarget } from '../../../lib/shopify-old-urls';

// An old Shopify `/policies/<name>` link: ONE permanent hop to the matching page; a name with no match is a normal 404.
export default async function OldPolicyPage({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<never> {
  const target = policyTarget((await params).name);
  if (!target) notFound();
  const store = await getStoreOrNotFound();
  permanentRedirect(await localizedRedirectUrl(store, target));
}
