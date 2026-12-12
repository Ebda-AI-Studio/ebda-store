import type { Metadata } from 'next';
import { CompareHub } from '@/components/CompareHub';
import { COMPARE_HUB } from '@/lib/compare';
import { pageMetadata } from '@/lib/seo';

const d = COMPARE_HUB['en'];

export const metadata: Metadata = pageMetadata('en', 'compare', d.title, d.desc);

export default function Page() {
  return <CompareHub locale="en" />;
}
