/**
 * The footer's copyright year, fixed at BUILD time (next.config.js inlines NEXT_PUBLIC_COPYRIGHT_YEAR into the static export), so
 * the server HTML and the hydrating client render the same year even on a page cached across New Year. Never a render-time
 * `new Date()` (tests/unit/no-render-time-nondeterminism.test.ts). The fallback only serves unit tests and `next dev`.
 */
/**
 * The fallback is a CONSTANT, not the clock, on purpose. `pageHash` (page-markup.tsx) renders these pages to feed the
 * sitemap's lastmod, and this file is imported on that path: a clock fallback re-hashed all 18 dated pages on 2027-01-01
 * because the footer's year had rolled over, so the registry needed a re-date for markup nobody had edited, and
 * tests/unit/marketing-page-lastmod.test.tsx went red on main. next.config.js supplies the real year to `next dev` and to
 * the build, so this value is only ever the one unit tests see. Changing it changes every page hash.
 */
const UNIT_TEST_COPYRIGHT_YEAR = 2026;

export const COPYRIGHT_YEAR: number =
  Number(process.env.NEXT_PUBLIC_COPYRIGHT_YEAR) || UNIT_TEST_COPYRIGHT_YEAR;
