# Payment marks served by the storefront

Trademarks of their owners, shown only to name the way a shopper can pay (nominative use). Each file here is a
byte-identical copy of the file of the same name in `apps/admin/public/provider-logos/` (see SOURCES.md there for the
origin of each); `packages/shared/src/providers/payment-marks.test.ts` fails when a copy drifts. These are NOT all
unaltered official files: the copies are trimmed and converted to WebP, and the Fawry file had its yellow ground removed
(a transparent background) before it entered the repo. Do not edit, recolour or redraw a file here further; the plan is
to replace both with the official files as supplied by each brand (to be requested) and update this table.

| File          | Method shown | Official source                                                 |
| ------------- | ------------ | --------------------------------------------------------------- |
| fawry.webp    | Pay at Fawry | https://www.fawry.com/wp-content/uploads/2023/05/fawry-Logo.png |
| instapay.webp | InstaPay     | https://commons.wikimedia.org/wiki/File:InstaPay_Logo.png       |

Status: Fawry (yellow ground removed, trimmed, WebP) and InstaPay (trimmed, WebP; taken from Wikimedia Commons, not a
brand kit) are stand-ins until the official files are supplied.

## Missing official files (lettered tile kept; nothing is drawn or imitated)

| Method        | Where the official mark comes from                                           |
| ------------- | ---------------------------------------------------------------------------- |
| Visa          | https://brand.visa.com (Visa Brand Center, logo downloads)                   |
| Mastercard    | https://brand.mastercard.com/brandcenter.html                                |
| Meeza         | https://www.meezadigital.com (Egyptian Banks Company; ask for the brand kit) |
| valU          | https://www.valu.com.eg (valU press / brand assets; ask partnerships)        |
| Apple Pay     | https://developer.apple.com/apple-pay/marketing/                             |
| Vodafone Cash | https://web.vodafone.com.eg (brand assets via Vodafone Egypt partnerships)   |
| Orange Cash   | https://www.orange.eg (brand assets via Orange Egypt partnerships)           |
| e& money      | https://www.eand.com (brand assets via e& Egypt partnerships)                |

Card shows a generic card pictogram until the Visa and Mastercard files are supplied, because `/payments/config` says
"card" and does not say which networks the gateway accepts.
