'use client';

import React, { createContext, useContext } from 'react';
import {
  productPhotoAspect,
  categoryPhotoAspect,
  type TemplateId,
  type StoreLayoutSettings,
} from '@ebda/shared';
import { useStore } from '../../contexts/StoreContext';

/**
 * Page settings > Image shapes > Product photos / Category photos, as the classes the cards draw.
 * `''` = the merchant made no choice (the value is the template's own): the card keeps the shape
 * it has today. Static strings so Tailwind keeps every class.
 */
export interface ImageShapes {
  product: '' | 'aspect-square' | 'aspect-[3/4]';
  category: '' | 'aspect-square' | 'aspect-[3/4]' | 'aspect-[2/3]';
}

const PRODUCT = { '1:1': 'aspect-square', '3:4': 'aspect-[3/4]' } as const;
const CATEGORY = { '1:1': 'aspect-square', '3:4': 'aspect-[3/4]', '2:3': 'aspect-[2/3]' } as const;

export function resolveImageShapes(
  sizing: StoreLayoutSettings['sizing'] | undefined,
  templateId: TemplateId
): ImageShapes {
  const p = productPhotoAspect(sizing?.productImageAspect, templateId);
  const c = categoryPhotoAspect(sizing?.categoryImageAspect, templateId);
  return { product: p ? PRODUCT[p] : '', category: c ? CATEGORY[c] : '' };
}

/** The editor preview draws the DRAFT's choice (the saved store layout is older than the page). */
const ImageShapesContext = createContext<ImageShapes | null>(null);

export function ImageShapesProvider({
  value,
  children,
}: {
  value: ImageShapes;
  children: React.ReactNode;
}) {
  return <ImageShapesContext.Provider value={value}>{children}</ImageShapesContext.Provider>;
}

const NO_CHOICE: ImageShapes = { product: '', category: '' };

/** `useStore` throws outside a StoreProvider: a card drawn there simply has no choice to follow. */
function useStoreIfAny(): ReturnType<typeof useStore> | null {
  try {
    return useStore();
  } catch {
    return null;
  }
}

export function useImageShapes(): ImageShapes {
  const draft = useContext(ImageShapesContext);
  const ctx = useStoreIfAny();
  if (draft) return draft;
  if (!ctx) return NO_CHOICE;
  return resolveImageShapes(ctx.layout?.sizing, ctx.store?.template);
}
