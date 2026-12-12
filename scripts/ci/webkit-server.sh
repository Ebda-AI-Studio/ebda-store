#!/usr/bin/env bash
# webkit-server.sh - WebKit for tests/safari on a hosted Linux runner, in Playwright's own image, which holds its system libraries. Installing those
# with apt hung on a slow Ubuntu mirror (run 48108716828: 5 minutes, then red). Only the browser runs in the container; the stack and the tests run
# on the machine. Starts the server, opens a page in it, and ends with exit 1 when that fails: the suite must never pass without a browser.
#   bash scripts/ci/webkit-server.sh && PW_TEST_CONNECT_WS_ENDPOINT=ws://127.0.0.1:4946/ npx playwright test -c playwright.safari.config.ts
set -euo pipefail
[ "$(uname -s)" = Linux ] || { echo "::error::webkit-server.sh is for the hosted Linux runners"; exit 1; }
# the tag is OUR Playwright version: a new version needs the new digest here, and says so below
VERSION=1.60.0
DIGEST=sha256:9bd26ad900bb5e0f4dee75839e957a89ae89c2b7ab1e76050e559790e946b948
HERE="$(node -p 'require("@playwright/test/package.json").version')"
[ "$HERE" = "$VERSION" ] || { echo "::error::Playwright is $HERE, webkit-server.sh has the image of $VERSION"; exit 1; }
IMAGE="mcr.microsoft.com/playwright:v$VERSION-noble@$DIGEST"

timeout -k 10 240 docker pull -q "$IMAGE"
docker run -d --name safari-webkit --init --ipc=host --network host --user pwuser \
  -v "$PWD/node_modules:/pw/node_modules:ro" -w /pw "$IMAGE" \
  node node_modules/playwright/cli.js run-server --host 127.0.0.1 --port 4946 >/dev/null
for _ in $(seq 1 10); do
  timeout -k 5 30 node -e '
    const { webkit } = require("@playwright/test");
    (async () => {
      const b = await webkit.connect("ws://127.0.0.1:4946/", { timeout: 10000 });
      const p = await b.newPage();
      await p.setContent("<span>متجر Store</span>");
      if (!((await p.locator("span").evaluate(e => e.getBoundingClientRect().width)) > 0)) throw new Error("laid out no text");
      console.log("webkit " + b.version() + " starts");
      await b.close();
    })().catch(e => { console.error(String(e.message || e).slice(0, 300)); process.exit(1); });' && exit 0
  sleep 2
done
docker logs --tail 30 safari-webkit
echo "::error::WebKit did not start"
exit 1
