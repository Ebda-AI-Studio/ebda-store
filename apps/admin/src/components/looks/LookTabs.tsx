'use client';

/**
 * The template picker's tab strip (brief B6), shared by the builder gallery and the onboarding
 * picker: «الكل» first, then one tab per BUILT business type (label = the family's `tabAr/tabEn`,
 * single source in @ebda/shared). One row that scrolls on phones with the selected tab brought into
 * view; selected = the soft nav tint. Arrow keys follow the reading direction (`rovingKeyDown`).
 */
import { useEffect, useRef } from 'react';
import {
  TEMPLATE_FAMILIES,
  builtLookTemplates,
  getLook,
  type LookId,
  type LookTemplate,
} from '@ebda/shared';
import { navItemClasses } from '@/components/ui/tokens';
import { useT } from '@/i18n/useT';
import { rovingKeyDown } from '@/app/stores/[id]/builder/_lib/roving';

export type PickerTab = 'all' | LookTemplate;

/** «All» + every built template in registry order; the store's own template stays even when unbuilt. */
export function pickerTabs(currentLook: string | null | undefined): PickerTab[] {
  const tabs: PickerTab[] = ['all', ...builtLookTemplates()];
  const current = getLook(currentLook);
  if (current && !tabs.includes(current.template)) tabs.push(current.template);
  return tabs;
}

/** A store with a look opens on its template's tab; a store with none opens on «All». */
export function defaultPickerTab(currentLook: LookId | string | null | undefined): PickerTab {
  return getLook(currentLook)?.template ?? 'all';
}

/** The business-type label of a template (`tabAr` / `tabEn`). */
export function familyTab(id: LookTemplate, locale: 'ar' | 'en'): string {
  const f = TEMPLATE_FAMILIES.find(x => x.id === id);
  return f ? (locale === 'ar' ? f.tabAr : f.tabEn) : id;
}

export function LookTabs({
  tabs,
  active,
  onChange,
  locale,
  idPrefix,
  panelId,
  label,
}: {
  tabs: readonly PickerTab[];
  active: PickerTab;
  onChange: (tab: PickerTab) => void;
  locale: 'ar' | 'en';
  idPrefix: string;
  panelId: string;
  label: string;
}) {
  const t = useT('builder.look');
  const list = useRef<HTMLDivElement>(null);

  // The selected tab is always in view, also when it was picked with the arrow keys or restored.
  useEffect(() => {
    const on = list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    on?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [active]);

  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      onKeyDown={e => rovingKeyDown(e, 'tab')}
      className="flex gap-1 overflow-x-auto border-b border-border pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:overflow-visible"
    >
      {tabs.map(id => (
        <button
          key={id}
          data-ui="nav"
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${id}`}
          aria-selected={active === id}
          aria-controls={panelId}
          tabIndex={active === id ? 0 : -1}
          onClick={() => onChange(id)}
          className={navItemClasses({ kind: 'tab', active: active === id })}
        >
          {id === 'all' ? t('tabAll') : familyTab(id, locale)}
        </button>
      ))}
    </div>
  );
}
