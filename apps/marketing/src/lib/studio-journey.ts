import type { JourneyStep } from '../components/Journey';
import { STUDIO_HOME } from './studio-home';
import type { Locale } from './site';

/**
 * The home's "See it working" journey (design v2.1 "System journey"; never a demo-store screenshot): ONE order inside Ebda Store, from the
 * first product to the shipment. Store only: Ebda Chat has its own section, so the first thing a merchant reads is one product. The
 * steps are the copy's (`STUDIO_HOME[locale].how.steps`); only the icons are chosen here. Western digits.
 */
const LABEL = {
  ar: 'رحلة طلب واحد في ابدأ ستور، من أول منتج لحد الشحن',
  en: 'One order in Ebda Store, from the first product to the shipment',
} as const;
const ICONS = ['box', 'bag', 'card', 'check', 'truck'] as const;

export function studioJourney(locale: Locale): { label: string; steps: JourneyStep[] } {
  return {
    label: LABEL[locale],
    steps: STUDIO_HOME[locale].how.steps.map(([text, state], i) => ({
      icon: ICONS[i]!,
      text,
      state,
    })),
  };
}
