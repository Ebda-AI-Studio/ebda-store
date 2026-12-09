import { normalizeLegacyTemplate, type TemplateId } from '@ebda/shared';
import type { TemplateComponents } from './types';

// Static imports of ONLY the chrome (header, footer, announcement bar) of each pack, so the storefront
// header and footer are in the HTML the server sends. The full pack (cards, grids, cart table...) stays
// behind the lazy `getTemplateComponents` import: the page bodies still wait for it, the chrome does not.
// Qamar, Souq, Jasmine and Lamma share the base footer and announcement bar; only their header differs.
import BaseFooter from './base/Footer';
import BaseAnnouncementBar from './base/AnnouncementBar';
import DahabHeader from './dahab/Header';
import DahabFooter from './dahab/Footer';
import DahabAnnouncementBar from './dahab/AnnouncementBar';
import QamarHeader from './qamar/Header';
import SouqHeader from './souq/Header';
import JasmineHeader from './jasmine/Header';
import LammaHeader from './lamma/Header';

export type ChromeComponents = Pick<TemplateComponents, 'Header' | 'Footer' | 'AnnouncementBar'>;

const chrome: Record<TemplateId, ChromeComponents> = {
  dahab: { Header: DahabHeader, Footer: DahabFooter, AnnouncementBar: DahabAnnouncementBar },
  qamar: { Header: QamarHeader, Footer: BaseFooter, AnnouncementBar: BaseAnnouncementBar },
  souq: { Header: SouqHeader, Footer: BaseFooter, AnnouncementBar: BaseAnnouncementBar },
  jasmine: { Header: JasmineHeader, Footer: BaseFooter, AnnouncementBar: BaseAnnouncementBar },
  lamma: { Header: LammaHeader, Footer: BaseFooter, AnnouncementBar: BaseAnnouncementBar },
};

/** The chrome of a store's template, resolved synchronously (server render included). */
export function getTemplateChrome(
  templateId: TemplateId | string | null | undefined
): ChromeComponents {
  return chrome[normalizeLegacyTemplate(templateId)];
}
