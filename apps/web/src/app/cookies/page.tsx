import type { Metadata } from 'next';
import { localizedMetadata } from '@/lib/seo/localized-metadata';
import CookiesClient from './CookiesClient';

export function generateMetadata(): Promise<Metadata> {
  return localizedMetadata({
    title: ['Cookie notice', 'إشعار ملفات تعريف الارتباط'],
    description: [
      'The cookies this store sets, which ones are optional, and how to change your choice.',
      'الملفات اللي بيحطها المتجر في متصفحك، والاختياري منها، وإزاي تغيّر اختيارك.',
    ],
  });
}

export default function CookiesPage() {
  return <CookiesClient />;
}
