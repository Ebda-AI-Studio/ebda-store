import type { Metadata } from 'next';
import { localizedMetadata } from '@/lib/seo/localized-metadata';
import SuccessClient from './SuccessClient';

// Track-B — see app/cart/page.tsx sibling comment; same rationale.
export const dynamic = 'force-dynamic';

export function generateMetadata(): Promise<Metadata> {
  return localizedMetadata({
    // The tab title is fixed at render time, before the payment is known: it must be true for a paid order, a
    // cash-on-delivery order AND an InstaPay order that still waits for the transfer.
    title: ['Order received', 'وصلنا طلبك'],
    description: ['We received your order.', 'طلبك وصلنا.'],
    robots: { index: false, follow: false },
  });
}

export default function CheckoutSuccessPage() {
  return <SuccessClient />;
}
