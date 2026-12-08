import type { Metadata } from 'next';
import { NotFoundPage } from '@/components/NotFoundPage';

/** The English 404. scripts/place-en-404.mjs moves its export to out/en/404.html, which the Worker serves for every missing /en/ address. */
export const metadata: Metadata = {
  title: { absolute: 'Page not found | Ebda AI Studio' },
  robots: { index: false, follow: true },
};

export default function Page() {
  return <NotFoundPage locale="en" />;
}
