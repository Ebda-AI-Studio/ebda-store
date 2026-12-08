# STORE-IPHONE-1: /store keeps its iPhone template showcase

Ruling STORE-IPHONE-1 (Ahmad, 2026-11-30). The no-demo-store-screenshots rule of design language v2.1 (ebda-foundation `design/DESIGN.md`, "Product visuals") has one exception: the Ebda Store landing (`/store`) keeps its iPhone. That is the hero phone, the scroll story (the Dahab store assembling frame by frame in an iPhone) and the template picker's phone previews. Every other marketing page (home, `/for/*`, `/compare/*`, `/whatsapp`) and the company site use HTML-built visuals.

What it means in code:

- UPDATE 2026-12-08 (STORY-PLAYS-1): the scroll-driven `--p` story below is replaced by a story that plays by time; the next line describes the old way and no longer applies.
- (old) The story's `--p` runs on the CSS scroll timeline (`animation-timeline: view()` on `.story`, range = the pinned stretch) with the rAF fallback in `StoryScroll`; transform and opacity only; fully visible with no JS or under reduced motion; frames are decoded ahead (`img.decode()` at idle). The story is about 1,200px tall (approved audit S8).
- `/store` follows exactly the approved audit rows S1-S10 (`business/ebda/audits/2026-11-30-marketing-perfect-proposal.md`).

Cost if wrong: a Dahab screenshot on a page that should have an HTML visual; the guard `demoRasterIssues` flags it and the exception is limited to `/store`.
