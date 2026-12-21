import type { CSSProperties } from 'react';
// The look travels with the component: a page that shows a notice without the home's imports (/features) rendered it unstyled.
import '../../../../packages/shared/src/foundation/tokens.css';
import '../../../../packages/shared/src/foundation/tech.css';

/** The ONE notification of the site (foundation `.ebda-notice`, Ruling NOTICE-ONE-LOOK-1): the real app icon, app name and "now", title, one line. */
export function Notice({
  app,
  now,
  title,
  line,
  i = 0,
  side,
  as: Tag = 'li',
}: {
  app: string;
  now: string;
  title: string;
  line: string;
  /** Its place in the sequence. */
  i?: number;
  /** Which side of the hero phone it stands on. */
  side?: 'l' | 'r';
  as?: 'li' | 'div';
}) {
  return (
    <Tag className="ebda-notice" data-side={side} style={{ '--i': i } as CSSProperties}>
      <img src="/icon-192.png" width={36} height={36} alt="" loading="lazy" />
      <div>
        <p className="ebda-notice-app">
          <span>{app}</span>
          <span>{now}</span>
        </p>
        <b>{title}</b>
        <span>{line}</span>
      </div>
    </Tag>
  );
}
