import { Home } from '@/components/Home';
import { pageMetadata } from '@/lib/seo';

// The home is the Ebda Store page (Ruling HOME-IS-STORE-1); /en/store redirects here.
export const metadata = pageMetadata('en', '');

export default function Page() {
  return <Home locale="en" />;
}
