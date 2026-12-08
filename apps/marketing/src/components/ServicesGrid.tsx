import { serviceInfo } from '@ebda/shared/brand';
import type { Locale } from '../lib/site';

/** One line icon per category (stroke only, currentColor; Ruling BRAND-TECH-1). Unknown ids render no icon. */
const ICONS: Record<string, string> = {
  software: 'M8 7 3 12l5 5M16 7l5 5-5 5M14 4l-4 16',
  ai: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z',
  training: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
};

/**
 * What the studio does: the three service categories of BRAND.services as a clean grid (the studio home and About), each
 * with its named sub-items (`plain` drops the icons: the home's hairline grid). Benefit lines only. Products (Ebda Store, Ebda Chat) are a separate section.
 */
export function ServicesGrid({ locale, plain = false }: { locale: Locale; plain?: boolean }) {
  return (
    <ul className="svc-grid">
      {serviceInfo(locale).map(s => (
        <li key={s.id} className="svc" data-service={s.id}>
          {!plain && ICONS[s.id] && (
            <svg
              className="svc-ic"
              viewBox="0 0 24 24"
              aria-hidden="true"
              focusable="false"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={ICONS[s.id]} />
            </svg>
          )}
          <h3>{s.name}</h3>
          <p>{s.benefit}</p>
          {s.items.length > 0 && (
            <ul className="svc-items">
              {s.items.map(i => (
                <li key={i.id}>{i.name}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
