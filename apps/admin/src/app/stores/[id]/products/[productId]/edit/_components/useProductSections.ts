'use client';

/**
 * Which section cards of the product form are open (B7.4). Open by default: the basics, photos, price and stock.
 * Closed by default: everything else, except details that already hold facts and gold pricing that is on. A section
 * with a validation error opens itself and scrolls into view (`reveal`), so a save refused for something inside a
 * closed card never looks like nothing happened.
 */
import { useCallback, useState } from 'react';

// pq-allow(unused-export): test seam, imported by useProductSections.test.tsx
export const SECTION_IDS = [
  'basic',
  'media',
  'pricing',
  'sizes',
  'inventory',
  'facts',
  'personalisation',
  'gold',
  'wholesale',
  'fulfilment',
  'sizeGuide',
  'seo',
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

// pq-allow(unused-export): test seam, imported by useProductSections.test.tsx
export function defaultOpenSections(
  o: { hasFacts?: boolean; goldOn?: boolean } = {}
): Record<SectionId, boolean> {
  return {
    basic: true,
    media: true,
    pricing: true,
    sizes: true,
    inventory: true,
    facts: o.hasFacts === true,
    personalisation: false,
    gold: o.goldOn === true,
    wholesale: false,
    fulfilment: false,
    sizeGuide: false,
    seo: false,
  };
}

/** DOM id of a section card (what `scrollIntoView` targets). */
export const sectionDomId = (id: SectionId) => `product-section-${id}`;

export function useProductSections() {
  const [open, setOpen] = useState<Record<SectionId, boolean>>(() => defaultOpenSections());

  const setSectionOpen = useCallback(
    (id: SectionId, value: boolean) => setOpen(prev => ({ ...prev, [id]: value })),
    []
  );
  /** Apply the load-time rules (facts present, gold on) once the product is known. */
  const applyDefaults = useCallback(
    (o: { hasFacts?: boolean; goldOn?: boolean }) => setOpen(defaultOpenSections(o)),
    []
  );
  /** Open a section and bring it into view once it has laid out. */
  const reveal = useCallback((id: SectionId) => {
    setOpen(prev => (prev[id] ? prev : { ...prev, [id]: true }));
    if (typeof window === 'undefined') return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    window.requestAnimationFrame(() => {
      document
        .getElementById(sectionDomId(id))
        ?.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    });
  }, []);

  return { open, setSectionOpen, applyDefaults, reveal };
}
