'use client';

/**
 * A look card and the grouped results around it (brief B6), shared by the builder gallery and the
 * onboarding picker. Card = hairline, radius 14 surface, 4:5 thumbnail (neutral skeleton until it
 * loads), look name, a muted family line («قالب قمر») and `forWhom` (2 lines max). The current look
 * wears a status pill on the thumbnail's start-top corner; the picked (not yet applied) card has a
 * 2 px primary border. The «All» tab groups every look under its business-type heading.
 */
import { useEffect, useId, useRef, useState } from 'react';
import {
  TEMPLATE_FAMILIES,
  looksForTemplate,
  type LookDefinition,
  type LookId,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { familyTab, type PickerTab } from './LookTabs';

function LookThumb({ id }: { id: string }) {
  const [loaded, setLoaded] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (img.current?.complete) setLoaded(true);
  }, []);
  return (
    <span
      className={`block aspect-[4/5] overflow-hidden rounded-md border border-border bg-muted ${
        loaded ? '' : 'animate-pulse motion-reduce:animate-none'
      }`}
    >
      {/* A fixed first-screen crop (360px wide webp); next/image adds nothing for a static asset. */}
      <img
        ref={img}
        src={`/looks/${id}.webp`}
        alt=""
        width={360}
        height={450}
        loading="lazy"
        decoding="async"
        onLoad={() => setLoaded(true)}
        className="h-full w-full object-cover object-top"
      />
    </span>
  );
}

export function LookCard({
  look,
  locale,
  current,
  selected,
  onPick,
  buttonRef,
}: {
  look: LookDefinition;
  locale: 'ar' | 'en';
  current: boolean;
  selected: boolean;
  onPick: (id: LookId) => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
}) {
  const t = useT('builder.look');
  const family = TEMPLATE_FAMILIES.find(f => f.id === look.template);
  const familyName = family ? (locale === 'ar' ? family.labelAr : family.labelEn) : look.template;
  return (
    <button
      ref={buttonRef}
      type="button"
      role="radio"
      aria-checked={selected}
      data-look={look.id}
      onClick={() => onPick(look.id)}
      className={`flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-2 text-start transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none ${
        selected
          ? 'border-primary outline outline-1 -outline-offset-1 outline-primary'
          : 'border-border hover:bg-accent'
      }`}
    >
      <span className="relative block">
        <LookThumb id={look.id} />
        {current && (
          <span className="absolute start-2 top-2 inline-flex h-6 items-center rounded-full bg-card px-2 text-xs font-semibold text-primary-ink shadow-sm">
            {t('currentBadge')}
          </span>
        )}
      </span>
      <span className="block text-base font-semibold text-foreground">{look.name[locale]}</span>
      <span className="block text-xs text-muted-foreground">
        {t('familyLine', { family: familyName })}
      </span>
      <span className="line-clamp-2 block text-sm text-muted-foreground">
        {look.forWhom[locale]}
      </span>
    </button>
  );
}

const GRID = 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3';
/**
 * The 4th column (from 1280, before a pick) only for a group with at least 4 cards: every template
 * ships 3 looks, and a 4-column grid under 3 cards would leave an empty column, which is exactly what
 * this layout exists to remove. Three cards fill the full width instead.
 */
const gridFor = (count: number, wide: boolean) =>
  `${GRID}${wide && count >= 4 ? ' xl:grid-cols-4' : ''}`;

/**
 * The cards of the active tab: one family, or every family under a heading on «All». A look is
 * listed when it is built, or when it is `keepId` (the store's own look stays visible even if it is
 * not built, but nothing unbuilt can be picked into). `wide` adds the 4th column from 1280 px (the
 * gallery before a pick: no pane, so no empty column).
 */
export function LookResults({
  tab,
  tabs,
  locale,
  keepId,
  currentId,
  pickedId,
  onPick,
  wide = false,
  cardRef,
}: {
  tab: PickerTab;
  tabs: readonly PickerTab[];
  locale: 'ar' | 'en';
  keepId: string | null;
  currentId: string | null;
  pickedId: string | null;
  onPick: (id: LookId) => void;
  wide?: boolean;
  cardRef?: (id: string, el: HTMLButtonElement | null) => void;
}) {
  const uid = useId();
  const visible = (l: LookDefinition) => l.status === 'built' || l.id === keepId;
  const card = (look: LookDefinition) => (
    <LookCard
      key={look.id}
      look={look}
      locale={locale}
      current={look.id === currentId}
      selected={look.id === pickedId}
      onPick={onPick}
      buttonRef={el => cardRef?.(look.id, el)}
    />
  );
  const groups = (tab === 'all' ? tabs.filter(x => x !== 'all') : [tab]) as Exclude<
    PickerTab,
    'all'
  >[];
  if (tab !== 'all') {
    const looks = looksForTemplate(tab).filter(visible);
    return (
      <div
        role="radiogroup"
        aria-label={familyTab(tab, locale)}
        className={gridFor(looks.length, wide)}
      >
        {looks.map(card)}
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {groups.map(id => {
        const looks = looksForTemplate(id).filter(visible);
        if (looks.length === 0) return null;
        return (
          <section key={id} aria-labelledby={`${uid}-h-${id}`} className="space-y-3">
            <h3 id={`${uid}-h-${id}`} className="text-sm font-semibold text-foreground">
              {familyTab(id, locale)}
            </h3>
            <div
              role="radiogroup"
              aria-labelledby={`${uid}-h-${id}`}
              className={gridFor(looks.length, wide)}
            >
              {looks.map(card)}
            </div>
          </section>
        );
      })}
    </div>
  );
}
