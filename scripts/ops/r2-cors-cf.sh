#!/usr/bin/env bash
# CORS rule of the public media bucket ebda-media (media.ebda.app): infra/r2/ebda-media.cors.json. The merged-to-main path is the workflow
# .github/workflows/cf-media-cors.yml; THIS is the fallback for a human when the CI token cannot write bucket settings. It changes the
# production bucket, so it only prints the commands unless run with --apply.
set -euo pipefail
BUCKET="${BUCKET:-ebda-media}"
FILE="$(cd "$(dirname "$0")/../.." && pwd)/infra/r2/ebda-media.cors.json"
APPLY=0; [ "${1:-}" = "--apply" ] && APPLY=1
run() { echo "+ $*"; [ "$APPLY" = 1 ] && "$@" || true; }
run npx wrangler r2 bucket cors set "$BUCKET" --file "$FILE"
echo "afterwards: npx wrangler r2 bucket cors list $BUCKET"
echo "verify:     curl -sI -H 'Origin: https://ameliaaurum.com' https://media.ebda.app/platform/instapay-qr.jpg | grep -i access-control-allow-origin"
