# Storefront small findings

- Row 3797: decide whether a `*.myebda.com` storefront document is missing before Next commits its status. Reuse the edge store verdict and the existing localized 404. A cold host may need one resolver lookup before rendering; a timeout or resolver outage is not a 404. Exercise returns/cart/policy, a resolved store, and a transient failure.
- Row 3796: correct the two English Dahab sample-review fixtures without translating or filtering any real shopper reviews. Changing already-seeded production data is outside this branch.
- Row 3790: the shared Studio HTML belongs to Foundation; handle upstream and vendor only after a release. No fork of the renderer in Store.
