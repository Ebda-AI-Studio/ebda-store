'use client';

import React from 'react';
import { getSectionDefinition, type SectionNode } from '@ebda/shared';
import { useLanguage } from '../../contexts/LanguageContext';

/**
 * Editor canvas only (`PageRenderer` renders it when `editorMode` is set, never on a public page):
 * where a hidden section would be, a 40 px dashed bar says it is hidden and offers "Show". The
 * overlay turns a click on the button into the same `setSectionHidden` the tree's toggle dispatches
 * (protocol `section-op` `show`), and a click anywhere else on the bar selects the section.
 * Neutral editor colours, not the template's palette, so it reads as editor chrome.
 */

/** Keyframes for the 200 ms expand (placeholder) and fade (revealed section); none under reduced motion. */
export const HIDDEN_SECTION_STYLES = `
@keyframes ebda-hidden-in{from{grid-template-rows:0fr;opacity:0}to{grid-template-rows:1fr;opacity:1}}
@keyframes ebda-reveal-in{from{opacity:0}to{opacity:1}}
[data-hidden-section][data-animate="true"]{animation:ebda-hidden-in 200ms var(--ebda-ease,ease-out)}
[data-builder-revealed]>*{animation:ebda-reveal-in 200ms var(--ebda-ease,ease-out)}
@media (prefers-reduced-motion:reduce){[data-hidden-section][data-animate="true"],[data-builder-revealed]>*{animation:none}}
`;

export function HiddenSectionPlaceholder({
  section,
  animate,
}: {
  section: SectionNode;
  /** True only when the merchant just hid it: not on load, so the page has no entrance animation. */
  animate: boolean;
}) {
  const { t, isRtl } = useLanguage();
  const def = getSectionDefinition(section.type);
  const name = (isRtl ? def?.labelAr : def?.labelEn) ?? section.type;
  return (
    <div
      data-hidden-section={section.id}
      data-animate={animate ? 'true' : 'false'}
      style={{ display: 'grid', gridTemplateRows: '1fr' }}
    >
      <div style={{ minHeight: 0, overflow: 'hidden' }}>
        <div className="mx-auto max-w-7xl py-2">
          <div
            className="flex h-10 w-full items-center justify-between gap-3 border border-dashed px-3 text-sm"
            style={{
              borderColor: 'hsl(0 0% 45% / 0.55)',
              color: 'hsl(0 0% 32%)',
              background: 'hsl(0 0% 100% / 0.9)',
            }}
          >
            <span className="min-w-0 truncate" title={name}>
              {t('{name} · hidden', '{name} · مخفي').replace('{name}', name)}
            </span>
            <button
              type="button"
              data-builder-action="show-section"
              className="h-8 shrink-0 px-2 text-sm font-medium underline underline-offset-2"
              style={{ color: 'hsl(0 0% 15%)' }}
            >
              {t('Show', 'اظهر')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
