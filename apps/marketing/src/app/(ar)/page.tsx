import { Home } from '@/components/Home';
import { pageMetadata } from '@/lib/seo';

// The home is the Ebda Store page (Ruling HOME-IS-STORE-1); /store redirects here.
export const metadata = pageMetadata('ar', '');

export default function Page() {
  return <Home locale="ar" />;
}
