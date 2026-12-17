import type { Metadata } from 'next';
import { localizedMetadata } from '@/lib/seo/localized-metadata';
import { notFound } from 'next/navigation';
import { ReviewForm } from './ReviewForm';
import { ReviewErrorView } from './ReviewErrorView';
import { API_URL } from '../../../../lib/api';
import { fetchWithDeadline } from '../../../../lib/fetch-deadline';
import { getStoreOrNotFound } from '../../../../lib/store-resolver';

interface ReviewProduct {
  id: string;
  name: string;
  nameAr?: string | null;
  images?: string[] | null;
  storeId: string;
}

interface ReviewStore {
  name: string;
  nameAr?: string | null;
  slug: string;
  logo?: string | null;
}

// Track-B (order-specific, must stay per-request) — see
// app/cart/page.tsx sibling comment; same rationale.
export const dynamic = 'force-dynamic';

export function generateMetadata(): Promise<Metadata> {
  return localizedMetadata({
    title: ['Submit Review', 'إضافة تقييم'],
    robots: { index: false, follow: false },
  });
}

interface PageProps {
  params: Promise<{ orderId: string; productId: string }>;
  searchParams: Promise<{ token?: string }>;
}

export default async function ReviewPage({ params, searchParams }: PageProps) {
  const { orderId, productId } = await params;
  const { token } = await searchParams;

  if (!token) notFound();

  // The store of THIS host. The API is strict: it takes the store from the request and never guesses
  // it from the order id. A host with no store gets the normal not-found page.
  const hostStore = await getStoreOrNotFound();

  let canSubmitData: { product: ReviewProduct; store: ReviewStore } | null = null;
  let errorCode: string | null = null;

  try {
    // API_URL already includes the /api/v1 prefix (see lib/api.ts) — do not
    // re-append it here or the request 404s on /api/v1/api/v1/...
    // A missed deadline lands in the catch below: the page's existing NETWORK state (a retry message).
    const res = await fetchWithDeadline(
      `${API_URL}/public/reviews/can-submit?orderId=${encodeURIComponent(orderId)}&productId=${encodeURIComponent(productId)}&token=${encodeURIComponent(token)}`,
      {
        cache: 'no-store',
        headers: {
          'X-Store-ID': hostStore.id,
          ...(hostStore.domain ? { 'x-store-domain': hostStore.domain } : {}),
        },
      }
    );

    const body = await res.json().catch(() => ({ error: 'UNKNOWN' }));

    if (!res.ok || !body.ok) {
      errorCode = body.error || 'UNKNOWN';
    } else {
      canSubmitData = { product: body.product, store: body.store };
    }
  } catch {
    errorCode = 'NETWORK';
  }

  if (errorCode) {
    return <ReviewErrorView error={errorCode} />;
  }

  return (
    <ReviewForm
      orderId={orderId}
      productId={productId}
      token={token}
      hostStoreId={hostStore.id}
      product={canSubmitData!.product}
      store={canSubmitData!.store}
    />
  );
}
