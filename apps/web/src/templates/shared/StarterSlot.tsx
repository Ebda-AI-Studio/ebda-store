'use client';

/**
 * Owner-only starter slot (brief B4.1). A data-driven section with nothing to show is `null` for a
 * visitor; inside the editor preview it renders this instead, so the owner of a new store sees
 * where products, categories, reviews and the banner will go, and what to do next.
 *
 * Gate: `useEditorMode()` (provided by `PageRenderer` only inside the editor canvas). The storefront
 * has no owner-session signal outside the preview, so a signed-in owner browsing the public URL
 * sees no slot; that gap is deliberate (no new auth path here) and tracked in the PR.
 *
 * Look: the section's own container, a 1 px dashed line in the look's border token, the look's
 * radius, one muted line and at most one outline button. No icon, no illustration, no entrance motion.
 */
import { translations, useLanguage } from '../../contexts/LanguageContext';
import { useEditorMode } from '../../builder/render/editor-mode';
import { DAHAB_BTN_SECONDARY } from '../dahab/ui';
import type { PackId } from './pack-styles';

export type StarterSection = 'hero' | 'products' | 'categories' | 'testimonials';

const COPY: Record<
  StarterSection,
  {
    line: keyof typeof translations;
    button?: keyof typeof translations;
    /** Admin page the button opens (canvas `open-admin`); the hero is edited in the editor itself. */
    target?: 'products' | 'categories';
  }
> = {
  hero: { line: 'Put your main banner photo here.', button: 'Add photo' },
  products: {
    line: 'Your products will show here.',
    button: 'Add your first product',
    target: 'products',
  },
  categories: {
    line: 'Your categories will show here.',
    button: 'Add a category',
    target: 'categories',
  },
  testimonials: { line: 'Customer reviews will show here after your first review.' },
};

const OUTLINE_BTN =
  'inline-flex min-h-11 items-center justify-center rounded-[var(--radius)] border border-input px-5 text-sm font-medium text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background';

export function StarterSlot({
  section,
  pack,
  dataKind,
  blockId,
  owner = false,
}: {
  section: StarterSection;
  pack?: PackId | string | null;
  /** Value for `data-empty-section` (the builder's own name for the section). */
  dataKind?: string;
  /** Builder block a click selects (the first hero slide). */
  blockId?: string;
  /** A signed-in owner/staff session. No storefront signal exists yet; reserved, never wired here. */
  owner?: boolean;
}) {
  const editorMode = useEditorMode();
  const { t } = useLanguage();
  if (!editorMode && !owner) return null;
  const copy = COPY[section];
  const tr = (k: keyof typeof translations) => t(k, translations[k]);
  const btnCls = pack === 'dahab' ? DAHAB_BTN_SECONDARY : OUTLINE_BTN;
  return (
    <section
      data-starter-slot={section}
      data-empty-section={dataKind ?? section}
      data-builder-block={blockId}
      className="px-4 sm:px-6 lg:px-8"
    >
      <div className="mx-auto max-w-7xl py-8 sm:py-12">
        <div
          className={`relative flex flex-col items-center justify-center gap-4 rounded-[var(--radius)] border border-dashed border-border px-6 pb-10 pt-12 text-center ${
            section === 'hero' ? 'min-h-[240px]' : 'min-h-[160px]'
          }`}
        >
          <span className="absolute start-3 top-3 text-xs text-muted-foreground">
            {tr('Only you can see this')}
          </span>
          <p className="max-w-md text-base text-muted-foreground">{tr(copy.line)}</p>
          {copy.button &&
            (copy.target ? (
              // The canvas intercepts this click and asks the admin to open the page (protocol `open-admin`).
              <button
                type="button"
                data-builder-action="open-admin"
                data-builder-target={copy.target}
                className={btnCls}
              >
                {tr(copy.button)}
              </button>
            ) : (
              // Hero: the click selects the section, where its slides are edited.
              <button type="button" className={btnCls}>
                {tr(copy.button)}
              </button>
            ))}
        </div>
      </div>
    </section>
  );
}
