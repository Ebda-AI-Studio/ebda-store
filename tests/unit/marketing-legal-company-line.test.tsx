/**
 * STORE-LEGAL-LINE-1222: the Store's own legal pages state the company's legal name, legal form and seat, in the words approved for
 * them. The sentences are written out here in full on purpose: a change of wording is a legal change and must fail this file.
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LegalPage } from '../../apps/marketing/src/components/LegalPage';
import { LEGAL_POLICIES, currentLegalVersion } from '../../packages/shared/src/legal';
import { COPY } from '../../apps/marketing/src/lib/content';

const NAME_EN =
  'Ebda Studio, One-Person Limited Liability Company, trading as Ebda AI Studio, based in Cairo, Egypt';
const REG_EN = 'Commercial register no. 322004, Cairo Investment commercial register office';
const REG_AR = 'سجل تجاري رقم 322004، مكتب سجل تجاري استثمار القاهرة';
const NAME_AR =
  'ابدأ ستوديو لتكنولوجيا المعلومات شركة شخص واحد محدودة المسئولية، المعروفة باسم ابدأ AI Studio، ومقرها القاهرة، مصر';

const LINES = {
  terms: {
    en: `These terms are an agreement between you and ${NAME_EN}, which owns and operates Ebda Store (the "Service").`,
    ar: `هذه الشروط اتفاق بينك وبين ${NAME_AR}، المالكة والمشغّلة لابدأ ستور («الخدمة»).`,
  },
  privacy: {
    en: `This policy explains how Ebda Store (a product of ${NAME_EN}) handles personal data under Egypt's Personal Data Protection Law No. 151 of 2020.`,
    ar: `توضح هذه السياسة كيف تتعامل ابدأ ستور (منتج من ${NAME_AR}) مع البيانات الشخصية وفق قانون حماية البيانات الشخصية المصري رقم 151 لسنة 2020.`,
  },
  refund: {
    en: `Ebda Store is owned and operated by ${NAME_EN}.`,
    ar: `ابدأ ستور مملوكة ل${NAME_AR}، وهي التي تديرها.`,
  },
  legal: {
    en: `The Service is a technology platform owned and operated by ${NAME_EN} ("we", "us"). ${REG_EN}.`,
    ar: `والخدمة منصة تقنية مملوكة ل${NAME_AR}، وتديرها («نحن»). ${REG_AR}. و«ابدأ AI Studio» هي علامتنا الخاصة بالشركة.`,
  },
} as const;

const text = (html: string) =>
  html.replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&amp;', '&');

describe('the Store legal pages name the company with its legal form and seat', () => {
  for (const page of ['terms', 'privacy', 'refund', 'legal'] as const)
    for (const locale of ['ar', 'en'] as const)
      it(`${locale} /${page}`, () => {
        expect(text(renderToStaticMarkup(<LegalPage locale={locale} page={page} />))).toContain(
          LINES[page][locale]
        );
      });

  it('each changed page carries its new version, and the name change is not marked important', () => {
    // LEGAL-NAME-AR-1223 added one version to each; privacy 1.4 (PRIVACY-MATERIAL-1223) stays the important one
    for (const [key, version] of [
      ['terms', '1.4'],
      ['privacy', '1.5'],
      ['legal', '1.3'],
    ] as const) {
      expect(currentLegalVersion(LEGAL_POLICIES, key)).toMatchObject({
        version,
        material: false,
        feeChange: false,
      });
    }
    expect(LEGAL_POLICIES.privacy.history.find(v => v.version === '1.4')?.material).toBe(true);
    for (const locale of ['ar', 'en'] as const)
      expect(COPY[locale].legalPages.refund.meta?.version).toBe('1.3');
  });
});
