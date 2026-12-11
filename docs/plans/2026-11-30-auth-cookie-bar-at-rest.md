# Auth pages: the cookie bar never overlays form actions (round 2)

Must work: on /signup /login /forgot-password /reset-password the consent sentence and the submit are visible and clickable at rest (nothing scrolled) and never covered at any scroll position, 390 and 1440, ar and en. The bar stays visible and answerable.
Flows exercised: the four pages x ar/en x 390/1440 in a real browser with the REAL tracker bar (client push from /signup for the three pages the tracker does not mount on).
Must NOT change: the tracker (packages/shared), consent storage, accept/decline, CSP, auth and submit logic; every other host keeps the fixed bar.
Done: Builder E2E spec green, fails with the layout reverted, before/after sheet in ~/Desktop/projects/\_worktrees/uiux-shots/cookie-bar-2/.

## Why #1220 failed at rest

It only appended a spacer (height --ebda-consent-h) at the END of the form column. The page still scrolled under a fixed bar, so at scroll 0 the bar (y 743-844 at 390) sat on top of the consent line and the submit; only the scrolled-to-bottom position was clear. Its spec used scrollIntoViewIfNeeded before measuring, so it never looked at rest.

## Why /login etc. showed no bar

The tracker mounts the bar only on EBDA_FUNNEL_PATHS (/signup, /verify-email, /onboarding; apps/admin/src/lib/ebda-tracker.ts). It stays in the DOM on a client navigation, so /login reached from /signup still has it; a direct load of /login never creates it. (An already answered consent cookie, shared on .ebda.app, also suppresses it everywhere.)

## Choice: option (b), dock on reserved space, no tracker change

AuthShell is `height: calc(100dvh - var(--ebda-consent-h, 0px))`, overflow hidden; the form column scrolls inside. The bar (fixed, bottom) lies exactly on the strip the layout left free, so it never overlaps the form at any scroll position. When the visitor answers, the tracker removes the variable and the shell is full height again. The #1220 spacer and html scroll-padding are removed (nothing scrolls under the bar any more). Chosen over in-flow (a) because it needs no change to the shared tracker and every other host stays byte-identical.

## Tests

tests/builder-e2e/auth-cookie-bar.e2e.ts in the Builder E2E job (path filter already covers apps/admin and packages/shared). Unit guard in auth-shell.consent-bar.test.ts. The old smoke spec was never run by a workflow and measured after scrollIntoView: removed.
