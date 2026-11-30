import type { Metadata } from 'next';
import { localizedMetadata } from '@/lib/seo/localized-metadata';
import CookiesClient from './CookiesClient';

export function generateMetadata(): Promise<Metadata> {
  return localizedMetadata({
    title: ['Cookie notice', 'إشعار ملفات تعريف الارتباط'],
    description: [
      'The cookies and browser storage this store uses, which ones are optional, and how to change your choice.',
      'ملفات تعريف الارتباط وتخزين المتصفح التي يستخدمها هذا المتجر، وأيها اختياري، وطريقة تغيير اختيارك.',
    ],
    // A platform notice served under both language prefixes like cart/checkout (LOCALE_SERVED_ROOTS): it is linked from
    // every footer but is not a landing page, so it stays out of the sitemap and out of the index (nothing to canonicalise).
    robots: { index: false, follow: true },
    // noindex: no canonical or hreflang either (the helper would add them on a locale-prefixed request)
    alternates: undefined,
  });
}

export default function CookiesPage() {
  return <CookiesClient />;
}
