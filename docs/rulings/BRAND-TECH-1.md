# BRAND-TECH-1 - no Arabic-Islamic ornament on the marketing site (Ahmad 2026-11-30)

Ruling BRAND-TECH-1 - the marketing site (ebda.app) carries no Arabic-Islamic ornament: no girih/arabesque lattices, medallions, arch frames, star dividers, gold foil, calligraphic watermark, canvas motif script or lantern demo/poster. Arabic TEXT stays (Arabic-first). The palette stays as colour (night #0A0B0C, gold #B08D57, lift #CBA873, cream; Ruling METAL-1). The tech language (v2, `docs/rulings/MKT-DESIGN-V2.md`) is a warm cream canvas with one or two flat night bands (`.band-dark`), hairline cards, IBM Plex Mono eyebrows, line icons and real product UI: no grid, dot, glow, noise or gradient backgrounds. The admin login "Nile night" is untouched (Ruling MKT-1130 Q3).

Supersedes: MKT-STUDIO-C-1, MKT-ARCH-1, MKT-SCRIPT-1, MKT-FOIL-1 and MKT-NO-HEXAGRAM-1 for the marketing site (the hexagram guard stays for the support sites help/docs/status, which still ship generated art).

Evidence: `tests/unit/marketing-no-hexagram.test.ts` (BRAND-TECH-1 block) fails if a motif file, the canvas script, the poster component or any `girih|motifs/|medallion|arch-poly` reference returns to `apps/marketing/src`.

Cost if wrong: one revert of visual assets (git history keeps the motif files).
