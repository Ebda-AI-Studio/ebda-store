# Media bucket CORS for storefront hosts (3D viewer on custom domains)

Register row "STORE: 3D viewer never loads on storefront custom domain" (2026-11-30).

**Cause.** `media.ebda.app` is a bare R2 custom domain on bucket `ebda-media` with a Worker-less route (docs/DEPLOYMENT.md). Only the bucket's
static CORS rule can answer a browser, and the live rule (set outside the repo) names `store.ebda.app` only, so a storefront on a merchant
custom domain or `<slug>.myebda.com` cannot `fetch` the `.glb` ("عرض الـ 3D مش متاح دلوقتي").

**Design.** CORS as code: `infra/r2/ebda-media.cors.json` = origins `*`, methods GET/HEAD, header `Range`, exposed `Content-Length`,
`Content-Range`, `Accept-Ranges`, `ETag`, no credentials. `*` is valid because the objects are public and the viewer's fetch is non-credentialed
(three `GLTFLoader` -> `FileLoader`, default credentials; no `crossOrigin`/`credentials` in `packages/ui/src/model3d`). The "never `*`"
rule applies to credentialed responses only; the API's CORS (credentialed, store-trust based) is untouched. Unit test
`tests/unit/media-bucket-cors.test.ts` pins the rule. `.github/workflows/cf-media-cors.yml` applies it on a main push touching the file and then
curls from `https://ameliaaurum.com` and `https://amelia.myebda.com` (ranged GET of `/platform/instapay-qr.jpg`), failing if no ACAO. Fallback:
`scripts/ops/r2-cors-cf.sh --apply`.

**Rejected: API proxy** (a Worker route streaming the `.glb` with the store-trust CORS). It worked in a workerd test but buffers up to 15 MB per
view through the API Worker (egress, CPU, memory, a measured hung stream).

**Verify live** (after apply): `curl -sI -H "Origin: https://ameliaaurum.com" https://media.ebda.app/<model path> | grep -i access-control` and the
same with `-H "Range: bytes=0-99"`; then a `.glb` on Amelia loads in the viewer. Uploads, signed URLs, image delivery and CSP are unchanged.
