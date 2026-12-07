import type { CSSProperties } from 'react';

/**
 * System journey (ebda-foundation design/DESIGN.md v2.1 "System journey hero", `journeyHtml` + `.ebda-journey`; Ruling: a hero is never a
 * demo-store screenshot). 4-5 hairline cards on the cream canvas joined by thin gold lines that light up in sequence (silver = in progress,
 * gold = done). Real text in an <ol>; the lines are aria-hidden. Order follows `dir`. Transform and opacity only, plays once, static when
 * the visitor prefers reduced motion. The foundation is vendored by `ebda-foundation sync` only once tagged, so the CSS lives in globals.css
 * (`.jr`) with the same numbers.
 */
const P = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
} as const;
const JOURNEY_ICONS = {
  chat: <path d="M5 6h14v9H10l-4 3v-3H5z" {...P} />,
  spark: <path d="M12 4v4M12 16v4M4 12h4M16 12h4M7 7l2 2M15 15l2 2M17 7l-2 2M9 15l-2 2" {...P} />,
  bag: <path d="M6 8h12l-1 11H7zM9 8a3 3 0 0 1 6 0" {...P} />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" {...P} />,
  box: <path d="M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8" {...P} />,
  card: <path d="M4 7h16v10H4zM4 11h16" {...P} />,
  search: <path d="M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM16 16l4 4" {...P} />,
  truck: (
    <path
      d="M3 7h11v9H3zM14 10h4l3 3v3h-7zM7 18.5a1.5 1.5 0 1 0 0-.01M17 18.5a1.5 1.5 0 1 0 0-.01"
      {...P}
    />
  ),
} as const;
type JourneyIcon = keyof typeof JOURNEY_ICONS;
// pq-allow(unused-export): the step shape of the stacked home and vertical heroes (#1159, #1160)
export type JourneyStep = { icon: JourneyIcon; text: string; state: string };

// pq-allow(unused-export): consumed by the home and vertical heroes in the stacked MKT-1130 PRs (#1159, #1160)
export function Journey({
  steps,
  label,
  plain = false,
}: {
  steps: readonly JourneyStep[];
  label: string;
  /** The boxless timeline of DESIGN-V22-1 (text + status dot on a gold line, no card borders): compact on a phone. Styles: studio-clarity.css. */
  plain?: boolean;
}) {
  if (steps.length < 4 || steps.length > 5) throw new Error('journey takes 4-5 steps');
  return (
    <ol className={plain ? 'jr jr-plain' : 'jr'} aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.text} style={{ '--i': i } as CSSProperties}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            {JOURNEY_ICONS[s.icon]}
          </svg>
          <span>{s.text}</span>
          <span data-state>{s.state}</span>
          {i < steps.length - 1 && <span className="jr-line" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
}
