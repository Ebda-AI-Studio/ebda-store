#!/usr/bin/env bash
# install-webkit.sh - the Playwright WebKit for tests/safari (hosted Linux runners only). Unlike Chromium (install-chromium.sh) the hosted image
# lacks some of its system libraries, so apt is always needed. No working browser = exit 1: the suite must never pass without one.
set -uo pipefail
[ "$(uname -s)" = Linux ] || { echo "::error::install-webkit.sh is for the hosted Linux runners"; exit 1; }
printf 'DPkg::Lock::Timeout "60";\nAcquire::Retries "2";\nAcquire::http::Timeout "10";\nAcquire::https::Timeout "10";\n' \
  | sudo tee /etc/apt/apt.conf.d/99ci-retry >/dev/null
works() {
  timeout -k 5 40 node -e '
    const { webkit } = require("@playwright/test");
    (async () => {
      const b = await webkit.launch({ timeout: 25000 });
      const p = await b.newPage();
      await p.setContent("<span>متجر Store</span>");
      if (!((await p.locator("span").evaluate(e => e.getBoundingClientRect().width)) > 0)) throw new Error("laid out no text");
      console.log("webkit " + b.version() + " starts");
      await b.close();
    })().catch(e => { console.error(String(e.message || e).slice(0, 600)); process.exit(1); });'
}
for attempt in 1 2; do
  # `timeout` runs as root inside sudo, so it can end apt-get too (see install-chromium.sh)
  timeout -k 10 110 npx playwright install webkit \
    && sudo env "PATH=$PATH" timeout -k 10 150 npx playwright install-deps webkit \
    && works && exit 0
  echo "WebKit is not ready (attempt $attempt/2)"
done
echo "::error::WebKit could not be installed"
exit 1
