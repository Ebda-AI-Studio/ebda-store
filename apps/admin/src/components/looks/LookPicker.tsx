'use client';

import { useId, useState } from 'react';
import { getLook, type LookId } from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { LookResults } from './LookCard';
import { LookTabs, defaultPickerTab, pickerTabs } from './LookTabs';

interface LookPickerProps {
  value: LookId | null;
  onChange: (id: LookId) => void;
  locale: 'ar' | 'en';
}

/**
 * Pick a storefront look: «All» then one tab per BUILT business type (registry order), its built
 * looks under it. The tabs and cards are the template gallery's own (`LookTabs`, `LookResults`, brief
 * B6); the registry (`LOOKS`, `status`) is the only source of names, copy and what is offered, so a
 * template that ships appears here with no edit. The store's current look (`value`) stays visible
 * even if it is not built, but nothing unbuilt can be picked into.
 */
export function LookPicker({ value, onChange, locale }: LookPickerProps) {
  const t = useT('looks.picker');
  const uid = useId();
  const tabs = pickerTabs(value);
  const [active, setActive] = useState(() => defaultPickerTab(getLook(value)?.id));
  const panelId = `${uid}-panel`;

  return (
    <div dir={locale === 'ar' ? 'rtl' : 'ltr'} className="space-y-4">
      <LookTabs
        tabs={tabs}
        active={active}
        onChange={setActive}
        locale={locale}
        idPrefix={uid}
        panelId={panelId}
        label={t('tabs')}
      />
      <div id={panelId} role="tabpanel" aria-labelledby={`${uid}-tab-${active}`}>
        <LookResults
          tab={active}
          tabs={tabs}
          locale={locale}
          keepId={value}
          currentId={null}
          pickedId={value}
          onPick={onChange}
        />
      </div>
    </div>
  );
}
