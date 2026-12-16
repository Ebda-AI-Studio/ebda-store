# Streetwear look (setup look choice, finding 3 of row 3417)

Status: PLAN ONLY, nothing built. Needs Ahmad's decision on the two open questions at the end before step 1.

## Ask

A fashion merchant who sells streetwear (sneakers, hoodies, drops) finds nothing in the 15 looks: Atelier is quiet boutique, Lookbook editorial, Vitrine occasion wear. Register row 3417: "no look for streetwear ... fourth Qamar look or a new template, design to ebda-foundation first".

## Recommendation: a fourth Qamar look, not a new template

- A look is DATA (Ruling LOOKS-1, `packages/shared/src/looks/registry.ts`: id, template, tokens, section mix, copy). A template is a skin family (own Header/Footer/cards, `TemplateId`, `stores.template`, the demo store, the five-template marketing story). Streetwear needs a different MOOD (loud type, dark ground, drop-led home), not different commerce components: the Qamar cards, header and footer already carry it. A new template would be weeks and a fork of components; a look is days.
- Id `qamar.drop` (name ar «دروب», en "Drop"), letter D, after Vitrine so the picker order and `defaultNewStoreLook` (Atelier) do not move.
- Revisit as a template only if a streetwear client needs components Qamar lacks (a size-run grid, a drop countdown, a lookbook-to-cart rail). None is asked for today.

## Foundation first (rule M07 / design-foundation-first)

1. `ebda-foundation/design/`: add the streetwear direction as a documented look direction (tokens, type pairing, what it must never do) and take it through impeccable + side by side against references. Ahmad approves the direction ONCE (rule M06). Output: a foundation PR with the direction and its token table.
2. Store pins the foundation version that carries it (`standard` pin bump PR, small), then step 3.
   No store code starts before the foundation PR is merged and Ahmad has approved the look at 390 and 1280.

## Direction to propose (for Ahmad's approval, not decided here)

- Ground: near-black page `#0F0F10`, surface `#18181A`, ink bone `#F2EFE8`, muted `#9A978F` (AA on the ground).
- One accent, NOT orange (brand rule): acid lime `#C6F432` with ink `#0F0F10` carrying it (check AA), used for the price drop, the badge and the primary button only.
- Type: a heavy condensed Latin display for headings (all caps, tight tracking) over the same Arabic stack the other Qamar looks use (display weight 800+ Arabic face); body IBM Plex Sans Arabic. Fonts added to `LOOK_FONT_SPECS` (`fonts.ts`) only if they ship an Arabic or Latin bold weight that loads from Google Fonts like the others.
- Shape: radius `none`, density `compact` (tight grid), image ratio `4/5`, motion `expressive`, `cardCta: 'quiet'`, `cardHover: 'lift'`, `cardBadge: 'accent'`, `overPhotoChrome: 'bare'`.
- Home mix (section registry only, no new section type): full-bleed hero with the copy bottom-start, a "New drop" featured-collection of 8 (4 columns, 2 on a phone, `productSource: newest`), a category-grid as chips, a product-carousel "Restock", editorial-collage, brand-story. Hero is a slider by merchant choice (content survives a look switch, plan amendment C6).
- Copy (Egyptian, short): forWhom «لمحل ستريت وير: سنيكرز وهوديز ودروب.» / "For a streetwear shop: sneakers, hoodies, drops." idea «الدروب الجديد في الأول.» / "The new drop comes first."

## Touch list (what a look costs: every place that knows the 15 / "three per template")

Code and data:

- `packages/shared/src/looks/registry.ts` (the look), `lockup.ts` (wordmark lockup, 'qamar.drop'), `mock-tokens.ts` (`heroAspect`), `fonts.ts` (`LOOK_FONT_SPECS`), `traits.ts` if it carries a per-look trait.
- Tests that pin "15 looks, 3 per template": `tests/unit/looks-registry.test.ts` (15 -> 16, Qamar 4), `looks-section-mix.test.ts:62`, `look-font-style.test.ts`, `apps/web/src/components/demo/DemoLookBar.test.tsx` (builtIds), `apps/web/src/templates/look-card-w2b.test.tsx` (it.each lists at :613/:638), `apps/admin/.../TemplateGallery.test.tsx`, `LookPicker.test.tsx`, `apps/api/workers-test/store-look*.test.ts` (id coverage), `tests/unit/marketing-looks-demo-links.test.ts`, `marketing-site.test.tsx:219-235` ("three looks" per template).
- Demo: `scripts/storedemo/seed.mjs` and `qamar-home.mjs` (a `qamar-drop` demo store, streetwear products and photos), `scenario-stores.mjs`, the demo bar list; `apps/marketing/src/lib/site.ts` `DEMO_STORES`.
- Setup pictures: `apps/admin/scripts/look-thumbs.mjs` (card thumbnail AR) and `look-thumbs-live.mjs` (EN + 780 px large, 2 languages) -> 3 new webp files per language; `apps/marketing/scripts/looks/shots.mjs`.

Copy that says "three looks" (must stay true):

- Marketing home and `LooksShowcase` (Qamar shows four phones), `apps/marketing/public/llms.txt` + `llms-full.txt` (generated from capabilities: fix the source, regenerate), `apps/help/content/{en,ar}/store-look-controls.mdx` (the look list), `docs/ebda/templates/looks.md` (the 15 table).
- Brand rule: help and marketing copy names the brand in full, never bare (the guard that caught #1488).

Not touched: commerce components, API, DB (a look id is a TEXT column; no migration), the editor (it already lists `looksForTemplate`).

## Steps and sizes

1. Foundation: direction doc + tokens + side-by-side (impeccable). Ahmad OK. [foundation PR, small]
2. Store pin bump. [tiny]
3. Look + tests + thumbs + demo store (one PR, group; builder). Visual: 390 + 1280 side by side vs the references for Ahmad's OK before merge.
4. Copy sweep ("three looks" -> "three or four", the Qamar list) + regenerate llms files + help article, same PR or a copy PR right after.
5. Live check on the demo store (`?look=qamar.drop`, AR and EN, 390 and 1280), the setup picker shows the new card with the large preview, a store can apply it and switch back (the existing look-switch tests cover keep/reset).

## Test that fails before (rule: a test that can fail)

`looks-registry.test.ts` pins Qamar at 4 looks and every look's tokens against the allow-lists; a `qamar.drop` contrast test asserts ink-on-page, muted-on-page, onAccent-on-accent are all >= 4.5:1 (the existing token contrast guard covers the others; add this id to its table so a bad colour fails).

## Risks

- Dark storefront on a shared card system: product photos with white backgrounds look harsh on near-black; mitigate with the look's `surface` behind the photo and `imageRatio 4/5`. Needs the side-by-side with real streetwear photos, not the linen demo set.
- A heavy Latin face with no Arabic cut: Arabic headings fall back to the Arabic display stack; check the mixed-script heading in the side-by-side.
- "No orange": acid lime must not read as yellow-orange on a phone screen; verify on a real phone render.

## Decisions needed from Ahmad

1. A fourth Qamar look (recommended) or a new template?
2. The direction above (near-black + bone + acid lime), or a different palette? (side-by-side after step 1 either way)
