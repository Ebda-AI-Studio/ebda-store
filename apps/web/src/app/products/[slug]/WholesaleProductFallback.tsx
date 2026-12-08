'use client';

/**
 * Wholesale-only product page for an APPROVED buyer (B2B review I2). The server renders a genuine 404 for a wholesale-only slug
 * (crawlers and anonymous shoppers must get the 404 status, and the cacheable HTML must hold nothing buyer-specific), so the
 * product page of a hidden product ends up in this segment's `not-found.tsx`. This client wrapper keeps that 404 as the
 * default and, for a signed-in shopper, asks the authenticated no-store `/public/wholesale/products/:slug` route: a member
 * gets the product page, everyone else keeps the 404 they were already shown.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useParams, usePathname } from 'next/navigation';
import { api } from '@/lib/api';
import { useOptionalAuth } from '../../../contexts/AuthContext';
import dynamic from 'next/dynamic';

// The product page is large and only an approved wholesale buyer ever reaches it: load it on demand (client only), so the
// app-wide 404 page, which now wraps its store 404 in this component, does not pull it into the web Worker bundle.
const ProductDetailClient = dynamic(() => import('./ProductDetailClient'), {
  ssr: false,
  loading: () => null,
});

type WholesaleProduct = NonNullable<
  Awaited<ReturnType<typeof api.getWholesaleProduct>>['data']
>['product'];

/** `/products/<slug>` or `/en|ar/products/<slug>`: the product slug of the visitor's URL, raw (still encoded). */
const PRODUCT_PATH = /^(?:\/(?:ar|en))?\/products\/([^/?#]+)\/?$/;

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

export default function WholesaleProductFallback({ children }: { children: ReactNode }) {
  const params = useParams<{ slug?: string }>();
  // The route param is empty when this 404 is rendered by the app-wide not-found page (the edge answers a thrown
  // notFound() with it, Ruling LOCALIZED-404-EDGE-1), so the visitor's own URL names the product then.
  const pathname = usePathname();
  const rawSlug = params?.slug ?? PRODUCT_PATH.exec(pathname ?? '')?.[1];
  const slug = rawSlug ? safeDecode(String(rawSlug)) : null;
  const isAuthenticated = useOptionalAuth()?.isAuthenticated ?? false;
  const [product, setProduct] = useState<WholesaleProduct | null>(null);

  useEffect(() => {
    if (!slug || !isAuthenticated) return;
    let cancelled = false;
    void api
      .getWholesaleProduct(slug)
      .then(res => {
        if (!cancelled && res.success && res.data) setProduct(res.data.product);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [slug, isAuthenticated]);

  if (product) return <ProductDetailClient initialProduct={product} />;
  return <>{children}</>;
}
