# MKT-1130-STORE-1 - /store restructure and scroll motion (Ahmad 2026-11-30)

Ruling MKT-1130-STORE-1 - /store goes from 21 sections to the order hero (zero-commission chips) -> payment/shipping logo strip -> story -> templates -> features (capabilities merged in) -> AI (3 visual tiles, rest collapsed) -> 3D -> pricing -> FAQ -> close; payments are the strip, not a section. A sticky bottom button shows on phones after the hero (Store sign-up on /store, the Chat app on /whatsapp so the "no Store CTA on the Chat page" guard still holds).

Motion rules (binding for marketing): scroll-DRIVEN first (`animation-timeline: view()`, no scroll handler); fallback is one IntersectionObserver (`ScrollFx`). Only opacity + translateY (24px), staggered by `--i`, never on the hero/LCP, nothing under `prefers-reduced-motion`, never per letter (Arabic joining), no wheel hijack (the old desktop glide was removed). The pinned story is 260vh and its `--p` comes from a CSS scroll timeline where supported.

Evidence (local build, Chrome, scripted scroll over the full page): 60 fps, 0 frames over 20 ms, 0 long tasks, CLS 0.007 at 390 and 0.0001 at 1440.

Cost if wrong: one revert of the section order and CSS; no data or route changes (the #payments and #capabilities anchors are gone).

Amended 2026-11-30 (MKT-DESIGN-V2): the pinned story is now 200vh (design v2.1: no pinned section over 200vh) and sits in a plain hairline frame, no phone bezel; the AI section is a flat night band with the AiAtWork timeline (the three AI tiles are gone); the hero chips became a 3-fact hairline strip; the hero visual is one real storefront crop.

Amended 2026-11-30 (STORE-IPHONE-1, Ahmad corrections): the story is an iPhone again (about 1,200px, Ruling STORE-IPHONE-1) and the AI section is again 3 visual before/after tiles with the other 5 collapsed (approved audit S4); the 3D band stays on /store (S3). The AiAtWork timeline and the plain-frame story of the MKT-DESIGN-V2 amendment are gone.
