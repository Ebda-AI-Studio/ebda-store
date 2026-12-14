import type { Metadata } from 'next';
import { localizedMetadata } from '@/lib/seo/localized-metadata';
import ReturnsClient from './ReturnsClient';

export function generateMetadata(): Promise<Metadata> {
  return localizedMetadata({
    title: ['Returns Policy', 'سياسة الإرجاع'],
    description: [
      'The return and exchange policy of this store.',
      'سياسة الإرجاع والاستبدال في المتجر ده.',
    ],
  });
}

export default function ReturnsPage() {
  return <ReturnsClient />;
}
