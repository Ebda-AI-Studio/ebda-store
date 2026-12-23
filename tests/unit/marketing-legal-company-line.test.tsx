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
  'ابدأ ستوديو لتكنولوجيا المعلومات شركة شخص واحد محدودة المسئولية، المعروفة باسم ابدأ ستوديو للذكاء الاصطناعي، ومقرها القاهرة، مصر';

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
    ar: `والخدمة منصة تقنية مملوكة ل${NAME_AR}، وتديرها («نحن»). ${REG_AR}. و«ابدأ ستوديو للذكاء الاصطناعي» هي علامتنا الخاصة بالشركة.`,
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

  it('each changed page carries its new version, and only privacy is marked important', () => {
    for (const [key, version, material] of [
      ['terms', '1.3', false],
      ['privacy', '1.4', true], // PRIVACY-MATERIAL-1223: nothing is sent by the mark itself
      ['legal', '1.2', false],
    ] as const) {
      expect(currentLegalVersion(LEGAL_POLICIES, key)).toMatchObject({
        version,
        material,
        feeChange: false,
      });
    }
    for (const locale of ['ar', 'en'] as const)
      expect(COPY[locale].legalPages.refund.meta?.version).toBe('1.2');
  });
});
