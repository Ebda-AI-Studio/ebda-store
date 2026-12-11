import type { Metadata, Viewport } from 'next';
import { NotFoundPage } from '@/components/NotFoundPage';
import { RootShell } from '@/components/RootShell';

export const metadata: Metadata = {
  title: 'الصفحة مش موجودة | ابدأ ستوديو للذكاء الاصطناعي',
  robots: { index: false, follow: true },
  icons: { icon: '/icon.svg', apple: '/apple-touch-icon.png' },
};
export const viewport: Viewport = { themeColor: '#FAFAFA', colorScheme: 'light dark' };

/** The Arabic 404 (out/404.html). Every address under /en/ gets the English one: app/(en)/en/not-found-page, exported as out/en/404.html. */
export default function NotFound() {
  return (
    <RootShell locale="ar">
      <NotFoundPage locale="ar" />
    </RootShell>
  );
}
