'use client';

import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { TEMPLATE_FAMILIES, type LookDefinition } from '@ebda/shared';
import { useT } from '@/i18n/useT';
import { lookDemoUrl } from './demo-url';

/**
 * The onboarding picker's details pane (brief B6). It shows what the card does not: the look's idea, the two crops the card lacks (the product
 * page and the phone home, only when `paneCrops` says they are committed) and a link to a live demo store wearing the look. It never repeats
 * the card's thumbnail or sentence, and the picker mounts it only once a look is picked. A hairline panel on the page, not a card, in the
 * flow after the cards so a phone reads cards, then this, then Continue.
 */
export function LookDetails({ look, locale }: { look: LookDefinition; locale: 'ar' | 'en' }) {
  const t = useT('builder.look');
  const family = TEMPLATE_FAMILIES.find(f => f.id === look.template);
  const kind = family ? (locale === 'ar' ? family.verticalAr : family.verticalEn) : '';
  return (
    <section
      data-testid="look-details"
      aria-label={t('detailLabel')}
      className="space-y-3 border-t border-border pt-4"
    >
      <div>
        <h3 className="text-base font-semibold text-foreground">{look.name[locale]}</h3>
        {kind && <p className="text-sm text-muted-foreground">{kind}</p>}
      </div>
      <p className="text-sm text-foreground">{look.idea[locale]}</p>
      {look.paneCrops && <Crops id={look.id} />}
      <a
        href={lookDemoUrl(look, locale)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary-ink underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {t('demoLink')}
        <ExternalLink className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      </a>
    </section>
  );
}

function Crops({ id }: { id: string }) {
  const t = useT('builder.look');
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const kinds = (['product', 'mobile'] as const).filter(k => !failed[k]);
  if (kinds.length === 0) return null;
  return (
    <div className="grid grid-cols-2 gap-2">
      {kinds.map(kind => (
        <img
          key={kind}
          src={`/looks/${id}-${kind}.webp`}
          alt={t(kind === 'product' ? 'cropProduct' : 'cropMobile')}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(f => ({ ...f, [kind]: true }))}
          className="aspect-[4/5] w-full rounded-md border border-border bg-muted object-cover object-top"
        />
      ))}
    </div>
  );
}
