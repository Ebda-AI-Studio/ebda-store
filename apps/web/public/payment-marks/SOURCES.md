# Payment marks served by the storefront

Trademarks of their owners, shown only to name the way a shopper can pay (nominative use). The registry that uses these
files is `packages/shared/src/providers/payment-marks.ts`; `payment-marks.test.ts` fails when a registered file is
missing or undocumented here, when its declared size is wrong, or when a copy of an admin logo drifts. Adding a mark is
one registry edit plus one file here plus one row below. A mark is shown only when the store's `/payments/config` says
the method is on.

| File          | Method shown | Source                                                                     | State                                                                                                                                                                   |
| ------------- | ------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| applepay.svg  | Apple Pay    | https://developer.apple.com/apple-pay/marketing/ (Apple Pay Mark, RGB SVG) | Official file, unaltered, only scaled. Clear space of 1/10 of its height, never used as a button. Registered, **not drawn yet**: the config cannot say Apple Pay is on. |
| meeza.png     | Meeza        | https://meeza-eg.com/about-us/ (the site's own 512 px image)               | Taken from Meeza's own site, unaltered, only scaled. No public brand kit found: ask Meeza for an SVG.                                                                   |
| fawry.webp    | Pay at Fawry | https://www.fawry.com/wp-content/uploads/2023/05/fawry-Logo.png            | Stand-in: trimmed, WebP, yellow ground removed (transparent background). Copy of the admin file.                                                                        |
| instapay.webp | InstaPay     | https://commons.wikimedia.org/wiki/File:InstaPay_Logo.png                  | Stand-in: trimmed, WebP; from Wikimedia Commons, not a brand kit. Copy of the admin file.                                                                               |

Do not edit, recolour or redraw a file here; replace it with an official one and update its row.

## Still missing (lettered tile or pictogram kept; nothing is drawn or imitated)

| Method        | Where the official mark comes from                                                                                    |
| ------------- | --------------------------------------------------------------------------------------------------------------------- |
| Visa          | https://brand.visa.com (Visa Brand Center); requires accepting Visa's terms                                           |
| Mastercard    | https://www.mastercard.com/brandcenter/us/en/download-artwork.html; requires accepting the Artwork Download Agreement |
| valU          | https://www.valu.com.eg (valU press / brand assets; ask partnerships)                                                 |
| Vodafone Cash | https://web.vodafone.com.eg (brand assets via Vodafone Egypt partnerships)                                            |
| Orange Cash   | https://www.orange.eg (brand assets via Orange Egypt partnerships)                                                    |
| e& money      | https://www.eand.com (brand assets via e& Egypt partnerships)                                                         |

Card shows a generic card pictogram until the Visa and Mastercard files are supplied and the config can say which
networks a gateway accepts (`/payments/config` says "card" only).
