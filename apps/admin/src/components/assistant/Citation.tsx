'use client';

import Link from 'next/link';
import { ExternalLink, MapPin } from 'lucide-react';
import { buttonVariants } from '@/components/ui/Button';
import { useT } from '@/i18n/useT';
import { hrefForPath, plainText, safeHref, type AssistantSegment } from '@/lib/assistant';

// A link chip carries a sentence here, so it wraps and grows inside its bubble; never under 44 px. A chip wider than the
// bubble stuck out of it, and the line break after it then showed as two blank lines.
const CHIP =
  'mx-0.5 h-auto min-h-11 max-w-[calc(100%-0.25rem)] shrink gap-1.5 whitespace-normal py-1.5 text-start align-middle';

const dropPunctuationLines = (text: string): string => {
  const cut = text.replace(/^[ \t]*[.,;:!?·…،؛؟()\[\]«»"'’“”]+[ \t]*$/gm, '');
  return cut.trim() ? cut : text;
};

/** One reply as text and links only. Reply text is plain text: no HTML, no markdown, no image element, so what the server sends can never inject markup. */
export function Segments({
  segments,
  storeId,
  onNavigate,
}: {
  segments: AssistantSegment[];
  storeId: string;
  onNavigate: () => void;
}) {
  const t = useT('assistant');
  // Text that is only punctuation or brackets (the model's closing ".", ")." or a lone quote; a dash is kept: it keeps two chips apart) is
  // never drawn on its own: it rendered as a stray line (registers 3513, 3673). That covers a whole piece next to a chip, and a LINE of a
  // longer piece ("chip" + ".\n\nNothing was changed ..."). A reply that is ONLY such a piece keeps it.
  const shown = segments
    .map(s => (s.kind === 'text' ? { ...s, text: dropPunctuationLines(s.text) } : s))
    .filter(
      s =>
        !(
          s.kind === 'text' &&
          segments.length > 1 &&
          /^[\s.,;:!?·…،؛؟()\[\]«»"'’“”]*$/.test(plainText(s.text))
        )
    );
  return (
    <>
      {shown.map((s, i) => {
        if (s.kind === 'text')
          return (
            <span key={i} dir="auto">
              {plainText(s.text)}
            </span>
          );
        if (s.kind === 'cap') {
          const href = hrefForPath(s.appPath, storeId);
          return href ? (
            <Link
              key={i}
              href={href}
              onClick={onNavigate}
              className={buttonVariants({
                variant: 'soft',
                size: 'sm',
                className: CHIP,
              })}
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {t('showMe')}: <span dir="auto">{s.label}</span>
              </span>
            </Link>
          ) : (
            <span key={i} dir="auto">
              {s.label}
            </span>
          );
        }
        const href = safeHref(s.kind === 'cite' ? s.url : s.href);
        const label = s.kind === 'cite' ? s.title : s.text;
        return href ? (
          <a
            key={i}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({
              variant: 'outline',
              size: 'sm',
              className: CHIP,
            })}
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span dir="auto">{s.kind === 'cite' ? `${t('source')}: ${label}` : label}</span>
          </a>
        ) : (
          <span key={i} dir="auto">
            {label}
          </span>
        );
      })}
    </>
  );
}
