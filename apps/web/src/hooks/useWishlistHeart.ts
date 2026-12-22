'use client';

import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { GUEST_CODES } from '@/lib/guest-codes';
import { recordSaved, savedListMark, useSavedProduct } from '@/lib/saved-products';
import { useEditorMode } from '../builder/render/editor-mode';
import { useLanguage, translations } from '../contexts/LanguageContext';
import { useStoreUrl } from '../contexts/StoreContext';

type Toasts = {
  success: (title: string, message: string) => void;
  error: (title: string, message: string) => void;
  replaceToast: (
    id: string,
    toast: {
      type: 'info';
      title: string;
      message: string;
      duration: number;
      action: { label: string; href: string; below: boolean };
    }
  ) => string;
};

/** One sign-in message on the page however many hearts are tapped: each replaces the last. */
let signInToastId = '';

/**
 * One heart, one behaviour: fill at once, save, and go back unless the server did it (a signed-out shopper is offered sign-in,
 * anything else gets the failure sentence). The API client resolves `{ success: false }` for a refused or unsent request; it
 * does not throw. A signed-in shopper's heart starts from the saved list (lib/saved-products.ts); a tap made before that list is
 * in can still meet DUPLICATE (the list already holds the product), which counts as saved.
 * In the page editor the heart only fills: nothing is sent for the merchant.
 */
export function useWishlistHeart(
  product: { id: string; name: string } | null | undefined,
  toast: Toasts | undefined
) {
  const { t } = useLanguage();
  const storeUrl = useStoreUrl();
  const editorMode = useEditorMode();
  const saved = useSavedProduct(editorMode ? null : (product?.id ?? null));
  /** This heart's own state while its request is under way, and for good where there is no list to follow. */
  const [own, setOwn] = useState<{ id: string; filled: boolean } | null>(null);
  const isWishlisted = own && own.id === product?.id ? own.filled : saved === true;
  // One request at a time: a save and a removal in flight together can finish in either order.
  const busy = useRef(false);

  const toggle = async () => {
    if (!product || busy.current) return;
    if (editorMode) {
      setOwn({ id: product.id, filled: !isWishlisted });
      return;
    }
    busy.current = true;
    const { id, name } = product;
    const was = isWishlisted;
    const before = own;
    const mark = savedListMark();
    setOwn({ id, filled: !was });
    const failed = (code?: string) => {
      setOwn(before);
      if (code && GUEST_CODES.has(code)) {
        // Path and filters of the page the shopper is on; sign-in accepts internal paths alone (safeInternalPath).
        const back = encodeURIComponent(window.location.pathname + window.location.search);
        signInToastId =
          toast?.replaceToast(signInToastId, {
            type: 'info',
            title: t('Sign in first', 'سجّل دخول الأول'),
            message: t(
              'Sign in to save this product to your wishlist.',
              'سجّل دخول عشان تحفظ المنتج في المفضلة.'
            ),
            duration: 10_000,
            action: {
              label: t('Sign In', translations['Sign In']),
              href: `${storeUrl('/auth/login')}?redirect=${back}`,
              below: true,
            },
          }) ?? '';
        return;
      }
      toast?.error(
        t('Error', 'خطأ'),
        t('Failed to update wishlist. Please try again.', 'معرفناش نحدّث المفضلة. جرّب تاني.')
      );
    };
    try {
      const res = was
        ? await api.delete(`/wishlist/product/${id}`)
        : await api.post('/wishlist', { productId: id });
      if (!res.success && (was || res.error?.code !== 'DUPLICATE')) return failed(res.error?.code);
      if (saved !== null) {
        recordSaved(id, !was, mark);
        setOwn(null);
      }
      if (was) {
        toast?.success(
          t('Removed from wishlist', 'اتشال من المفضلة'),
          t(`${name} removed from your wishlist`, `شيلنا ${name} من المفضلة`)
        );
      } else {
        toast?.success(
          t('Added to wishlist', 'اتضاف للمفضلة'),
          t(`${name} added to your wishlist`, `ضفنا ${name} للمفضلة`)
        );
      }
    } catch {
      failed();
    } finally {
      busy.current = false;
    }
  };

  return { isWishlisted, toggle };
}
