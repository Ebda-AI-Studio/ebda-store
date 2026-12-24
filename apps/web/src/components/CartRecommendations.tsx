'use client';

import { useState, useEffect } from 'react';
import type { RecommendedProduct } from '../hooks/useProductRecommendations';
import { useCart } from '../contexts/CartContext';
import { useLanguage } from '../contexts/LanguageContext';
import { useStore, useStoreUrl, useStoreTemplate } from '../contexts/StoreContext';
import { StorefrontProductCard } from '../templates/shared/StorefrontProductCard';
import { API_URL } from '@/lib/api';
import { recommendedToTemplateProduct } from '../templates/adapters';

interface CartRecommendationsProps {
  storeId: string;
  productIds: string[];
}

export function CartRecommendations({ storeId, productIds }: CartRecommendationsProps) {
  const [products, setProducts] = useState<RecommendedProduct[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const { addItem, items: cartItems } = useCart();
  const { language, t } = useLanguage();
  const { store, layout } = useStore();
  const storeUrl = useStoreUrl();
  const templateId = useStoreTemplate();
  // The merchant's price switch only: the card's size and frame settings shape the upright card, not a row.
  const productCardDefaults = layout?.productCardDefaults;
  const isRtl = language === 'ar';

  useEffect(() => {
    if (!storeId || productIds.length === 0) {
      setIsLoading(false);
      return;
    }

    // An answer for an earlier cart must never replace the one for the cart on screen.
    let live = true;

    async function fetchRecommendations() {
      setIsLoading(true);
      try {
        const sessionId =
          typeof window !== 'undefined' ? localStorage.getItem('sessionId') || '' : '';
        const idsParam = productIds.join(',');
        const res = await fetch(
          `${API_URL}/public/${storeId}/cart/recommendations?products=${idsParam}`,
          {
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Session-ID': sessionId,
              'X-Store-ID': storeId,
            },
          }
        );
        if (!res.ok) return;
        const data = await res.json();
        // The route answers `{ recommendations }` (recommendation.routes.ts);
        // this read `data.products`, which never existed, so the section had
        // never rendered on any store.
        const recs: RecommendedProduct[] | undefined = data.data?.recommendations;
        if (live && data.success && recs?.length) {
          setProducts(recs.slice(0, 4));
        }
      } catch {
        // Non-critical.
      } finally {
        if (live) setIsLoading(false);
      }
    }

    fetchRecommendations();
    return () => {
      live = false;
    };
  }, [storeId, productIds.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading || products.length === 0) return null;

  const cartQuantities: Record<string, number> = {};
  for (const item of cartItems) cartQuantities[item.productId] = item.quantity;

  const handleAdd = async (productId: string) => {
    const p = products.find(x => x.id === productId);
    if (!p) return false;
    // Add-to-cart toast is centralized in CartContext.addItem
    // (Group E) — don't double-toast from per-component callers.
    return addItem({
      id: p.id,
      name: p.name,
      nameAr: p.nameAr,
      price: p.price,
      slug: p.slug,
      image: p.images?.[0]?.url,
    });
  };

  return (
    <div
      className="mb-8 rounded-2xl border border-border bg-card p-6 shadow-sm"
      data-zone="products"
    >
      <h2 className="text-lg font-bold text-foreground">
        {t('You might also need', 'قد تحتاج أيضاً')}
      </h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        {t('Recommended based on your cart', 'موصى به بناءً على سلتك')}
      </p>
      {/* Row 3517 e: the template's full-width grid left empty columns and a tall block under the cart for 1 to 3
          products. One compact row each (the card's own `row` layout): a short list has no holes. */}
      <div className={`grid gap-3 ${products.length > 1 ? 'lg:grid-cols-2' : ''}`}>
        {products.map(p => (
          <StorefrontProductCard
            key={p.id}
            orientation="row"
            product={recommendedToTemplateProduct(p)}
            isRtl={isRtl}
            currency={store.currency}
            // Dahab's own card has no row layout: the shared card draws its rows.
            pack={templateId === 'dahab' ? undefined : templateId}
            showCardPrice={
              store.theme?.showPriceOnCards === false ? false : productCardDefaults?.showCardPrice
            }
            urlPrefix={storeUrl('')}
            onAddToCart={handleAdd}
            quantityInCart={cartQuantities[p.id]}
          />
        ))}
      </div>
    </div>
  );
}
