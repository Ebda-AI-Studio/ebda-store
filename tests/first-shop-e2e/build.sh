#!/usr/bin/env bash
# Builds the four Workers the first-shop journey boots (tests/first-shop-e2e/stack.mjs), each the way its deploy workflow builds it:
# same generator (cf-setup-local.sh), same OpenNext build (cf-build.sh), same wrangler bundle. Output: .first-shop/<app>/.
# The production host names are baked in ON PURPOSE: the journey maps every host to this machine, so cookies, origins and CSP are the real ones.
# Never uploads anything (`--dry-run`).
#   bash tests/first-shop-e2e/build.sh [accounts api admin web]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/.first-shop"
APPS=("$@"); [ "$#" -gt 0 ] || APPS=(accounts api admin web)
export WRANGLER_SEND_METRICS=false NEXT_TELEMETRY_DISABLED=1
mkdir -p "$OUT"

# cf-setup-local.sh and next build overwrite three committed files per app: keep the committed ones and put them back, whatever happens.
KEEP="$(mktemp -d)"
restore() {
  for f in apps/{web,admin}/{wrangler.jsonc,open-next.config.ts,next-env.d.ts}; do
    if [ -f "$KEEP/$f" ]; then cp "$KEEP/$f" "$ROOT/$f"; fi
  done
  rm -rf "$KEEP"
}
trap restore EXIT

bundle() { # <app>: wrangler's own bundle, with the UTF-8 preload the deploys use
  rm -rf "${OUT:?}/$1"
  (cd "$ROOT/apps/$1" && NODE_OPTIONS="--max-old-space-size=4096 --require $ROOT/scripts/ci/esbuild-utf8.cjs" \
    npx wrangler deploy --dry-run --outdir "$OUT/$1")
  cp "$ROOT/apps/$1/wrangler.jsonc" "$OUT/$1.wrangler.jsonc" # the config this bundle was built with; stack.mjs reads the bindings from it
}

for app in "${APPS[@]}"; do
  start=$SECONDS
  case "$app" in
    accounts | api)
      bundle "$app"
      # a Worker with an `assets` block (accounts serves its Plex fonts) needs that directory next to its bundle: stack.mjs points
      # `assets.directory` at <app>-assets
      rm -rf "${OUT:?}/$app-assets"
      if [ -d "$ROOT/apps/$app/public" ] && grep -q '"assets"' "$ROOT/apps/$app/wrangler.jsonc"; then
        cp -R "$ROOT/apps/$app/public" "$OUT/$app-assets"
      fi
      ;;
    web | admin)
      mkdir -p "$KEEP/apps/$app"
      cp "$ROOT/apps/$app/wrangler.jsonc" "$ROOT/apps/$app/open-next.config.ts" "$ROOT/apps/$app/next-env.d.ts" "$KEEP/apps/$app/"
      # as cf-web-deploy.yml / cf-admin-deploy.yml: the page cache only on web, shops on the store zone (myebda.com)
      export EBDA_STORE_ZONE_ENABLED=true NEXT_PUBLIC_EBDA_STORE_ZONE_ENABLED=true
      OPENNEXT_CACHE="$([ "$app" = web ] && echo true || echo false)" CF_SETUP_SKIP_DEPS=1 bash "$ROOT/scripts/cf-setup-local.sh" "$app"
      bash "$ROOT/scripts/cf-build.sh" "$app"
      bundle "$app"
      rm -rf "$OUT/$app-assets"
      cp -R "$ROOT/apps/$app/.open-next/assets" "$OUT/$app-assets"
      ;;
    *) echo "unknown app $app" >&2; exit 64 ;;
  esac
  echo "first-shop build: $app in $((SECONDS - start)) s"
done
