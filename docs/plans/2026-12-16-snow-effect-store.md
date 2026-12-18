# Snow effect, store side (SNOW-EFFECT-1216)

The component (flake maths, `snowGate`, `snow.css`) is vendored from ebda-foundation v0.4.19 (#1506). This is the Store side: the setting, the editor switch and the storefront mount.

## Setting

Three keys in the store theme, so they ride the existing draft / publish / rollback path (`draftThemeSchema`, `PUT /theme`):

| Key            | Type              | Meaning                                                      |
| -------------- | ----------------- | ------------------------------------------------------------ |
| `snowEnabled`  | boolean           | The switch. Absent or anything but `true` = off.             |
| `snowDensity`  | `low` or `medium` | Flake count (18 or 32). Anything else = low.                 |
| `snowOnPhones` | boolean           | Show on phones. Absent = on (the reference shows on mobile). |

## Editor

A group "Effects" («تأثيرات») in `THEME_SETTINGS_SCHEMA`, shown in the Theme panel as its own accordion (not buried in Advanced): «تأثير التلج», «كمية التلج» (خفيف / متوسط), «إظهار التلج على الموبايل». Every template.

## Storefront

`SnowMount` (root layout, inside the providers) asks `storeSnowGate`. Switch off: it renders nothing, reads no media query and never requests the layer, so no chunk and no CSS load. Switch on and the gate passes: `SnowLayer` (flakes, `snow.css`) is dynamically imported after idle. It is `aria-hidden`, `pointer-events: none`, takes no space, pauses on a hidden tab.

## The gate (the review note on #1506)

The foundation `snowGate` checks the first two path segments only, so `/shop/en/checkout` would snow. `storeSnowGate` first NORMALISES the path (query, hash, matrix parameters, percent-encoding up to twice, case, repeated slashes, `.` and `..`, a file extension) and refuses if ANY segment is an excluded page, then runs the foundation gate on the normalised path. Cost: a page whose own slug equals an excluded word (a product called `order`) gets no snow, which is the safe side.

## Not verified

- Not seen on a live storefront (no deploy yet): the live check is the switch on a store in Arabic and English at 390 and 1280, a store-subdomain and a custom domain, snow on the home page, none on `/cart` and `/checkout`, none with reduced motion.
- The look of the flakes on every look is the foundation's (pale ice blue with a hairline dark edge); not reviewed by Ahmad on a store.
