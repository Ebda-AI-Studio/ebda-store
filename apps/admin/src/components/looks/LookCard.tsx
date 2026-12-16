'use client';

/**
 * A look card and the grouped results around it (brief B6), shared by the builder gallery and the
 * onboarding picker. Card = hairline, radius 14 surface, 4:5 thumbnail (neutral skeleton until it
 * loads), look name, a muted family line («قالب قمر») and `forWhom` (2 lines max). The current look
 * wears a status pill on the thumbnail's start-top corner; the picked (not yet applied) card has a
 * 2 px primary border. The «All» tab groups every look under its business-type heading.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import {
  TEMPLATE_FAMILIES,
  looksForTemplate,
  type LookDefinition,
  type LookId,
} from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { familyTab, type PickerTab } from './LookTabs';
import { LookPreviewDialog, lookThumbSrc } from './LookPreviewDialog';

function LookThumb({ id, locale }: { id: string; locale: 'ar' | 'en' }) {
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
        src={lookThumbSrc(id, locale)}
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
  tabStop = true,
  groupName,
}: {
  look: LookDefinition;
  locale: 'ar' | 'en';
  current: boolean;
  selected: boolean;
  onPick: (id: LookId) => void;
  buttonRef?: (el: HTMLInputElement | null) => void;
  /** Roving tabindex: only the group's tab stop is 0, the arrow keys reach the rest. */
  tabStop?: boolean;
  /** Native radio group name (one per visible group), so a screen reader counts "2 of 3". */
  groupName: string;
}) {
  const t = useT('builder.look');
  const family = TEMPLATE_FAMILIES.find(f => f.id === look.template);
  const familyName = family ? (locale === 'ar' ? family.labelAr : family.labelEn) : look.template;
  const descId = `${useId()}-desc`;
  const [previewing, setPreviewing] = useState(false);
  const previewBtn = useRef<HTMLButtonElement>(null);
  // A real radio inside its label (name = the look name), visually hidden: the whole card is the tap
  // target (far over 44 px) and wears the focus ring when the radio has keyboard focus. A click on the
  // label clicks the radio, so picking the already-picked card still re-opens the pane.
  const card = (
    <label
      data-look-card={look.id}
      className={`relative flex min-h-11 min-w-0 cursor-pointer flex-col gap-2 rounded-lg border bg-card p-2 text-start transition-colors duration-150 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background motion-reduce:transition-none ${
        selected
          ? 'border-primary outline outline-1 -outline-offset-1 outline-primary'
          : 'border-border hover:bg-accent'
      }`}
    >
      <input
        ref={buttonRef}
        type="radio"
        name={groupName}
        checked={selected}
        onChange={() => {}}
        onClick={() => onPick(look.id)}
        aria-label={look.name[locale]}
        aria-describedby={descId}
        tabIndex={tabStop ? 0 : -1}
        data-look={look.id}
        className="peer sr-only"
      />
      <span className="relative block">
        <LookThumb id={look.id} locale={locale} />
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
      <span id={descId} className="line-clamp-2 block text-sm text-muted-foreground">
        {look.forWhom[locale]}
      </span>
    </label>
  );
  return (
    <div className="relative min-w-0">
      {card}
      {/* A sibling of the label (a button inside it would also pick the look): a 44 px target on the thumbnail's end corner. */}
      <button
        ref={previewBtn}
        type="button"
        onClick={() => setPreviewing(true)}
        aria-label={t('previewOpen', { look: look.name[locale] })}
        data-look-preview={look.id}
        className="absolute end-4 top-4 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-card px-3 text-xs font-semibold text-foreground shadow-sm ring-1 ring-border hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t('preview')}
      </button>
      {previewing && (
        <LookPreviewDialog
          look={look}
          locale={locale}
          onPick={onPick}
          onClose={() => {
            setPreviewing(false);
            previewBtn.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/**
 * Arrow keys inside one card group move FOCUS between the cards (a pick opens the details pane and moves
 * focus into it, so moving must not pick): Space / Enter picks. ArrowLeft / ArrowRight follow the reading
 * direction (swapped in RTL); ArrowDown / ArrowUp step one card; Home / End jump to the ends.
 */
function groupKeyDown(e: KeyboardEvent<HTMLElement>, rtl: boolean) {
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('input[type="radio"]'));
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0 || e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === 'Enter') {
    // A native radio ignores Enter; a card picks on Enter like the button it replaced.
    e.preventDefault();
    items[at]?.click();
    return;
  }
  let to = -1;
  if (e.key === 'ArrowRight') to = at + (rtl ? -1 : 1);
  else if (e.key === 'ArrowLeft') to = at + (rtl ? 1 : -1);
  else if (e.key === 'ArrowDown') to = at + 1;
  else if (e.key === 'ArrowUp') to = at - 1;
  else if (e.key === 'Home') to = 0;
  else if (e.key === 'End') to = items.length - 1;
  else return;
  e.preventDefault();
  items[Math.min(items.length - 1, Math.max(0, to))]?.focus();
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
  cardRef?: (id: string, el: HTMLInputElement | null) => void;
}) {
  const uid = useId();
  const visible = (l: LookDefinition) => l.status === 'built' || l.id === keepId;
  const group = (
    looks: LookDefinition[],
    aria: { 'aria-label'?: string; 'aria-labelledby'?: string },
    groupKey: string
  ) => {
    const stop = looks.find(l => l.id === pickedId)?.id ?? looks[0]?.id;
    return (
      <div
        role="radiogroup"
        {...aria}
        onKeyDown={e => groupKeyDown(e, locale === 'ar')}
        className={gridFor(looks.length, wide)}
      >
        {looks.map(look => (
          <LookCard
            key={look.id}
            look={look}
            locale={locale}
            current={look.id === currentId}
            selected={look.id === pickedId}
            tabStop={look.id === stop}
            groupName={`${uid}-g-${groupKey}`}
            onPick={onPick}
            buttonRef={el => cardRef?.(look.id, el)}
          />
        ))}
      </div>
    );
  };
  const groups = (tab === 'all' ? tabs.filter(x => x !== 'all') : [tab]) as Exclude<
    PickerTab,
    'all'
  >[];
  if (tab !== 'all') {
    const looks = looksForTemplate(tab).filter(visible);
    return group(looks, { 'aria-label': familyTab(tab, locale) }, tab);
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
            {group(looks, { 'aria-labelledby': `${uid}-h-${id}` }, id)}
          </section>
        );
      })}
    </div>
  );
}
