# Storefront speed 2 (2026-12-11)

- Must work: gallery (multi-select) uploads get WebP widths; home and related-product carousels stop preloading photos below the fold.
- Flows: batch upload (workerd merchant journey), home page carousel, product page carousel.
- Must not change: the look, single upload, import copy, the variants switch (stays off in this change).
- Done: workerd test red then green, PR with before numbers. No merge.

## Steps

1. `POST /uploads/images` calls `generateImageVariants` per file (workerd test first).
2. `ProductCarousel` no longer marks its first four cards `priority`.

## After merge (operator, production)

Backfill each store with `POST /admin/images/backfill-variants` until `nextCursor` is null and `failed` is 0, check a few variant URLs,
then set the repo variable `NEXT_PUBLIC_IMAGE_VARIANTS=1` and redeploy web (`docs/ENVIRONMENT.md`).
