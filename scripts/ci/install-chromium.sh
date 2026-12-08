#!/usr/bin/env bash
# install-chromium.sh — the Playwright Chromium the CI tests drive (Ruling CI-MAC-RUNNER-1).
# macOS (the ebda-mac runner): no apt and no --with-deps; the browser lives in the runner's local cache
#   (PLAYWRIGHT_BROWSERS_PATH from the runner .env), so this is a no-op once the pinned revision is there.
# Linux (hosted ubuntu): 1) download the browser only, 2) START it (both binaries the tests use) and check for an Arabic
#   font, 3) ask apt for system packages only when step 2 fails, then repeat step 2. The hosted image already holds every
#   library, so a slow Ubuntu mirror no longer stops the tests (run 48085976906: 10 minutes of font downloads, then red).
#   No working browser = exit 1: some unit tests skip themselves without one, so this step must never pass without it.
set -uo pipefail
if [ "$(uname -s)" = Darwin ]; then
  exec npx playwright install chromium
fi

# Worst case 2 x 140 + 2 x 130 s plus the launches: inside the 10-minute step limit (Ruling CI-FAILFAST-1).
BROWSER_SECONDS=${BROWSER_SECONDS:-140}
APT_SECONDS=${APT_SECONDS:-130}

# `node -e` resolves @playwright/test from the CURRENT directory: prod-smoke-journey.yml runs this outside the repo root.
browser_works() {
  timeout -k 5 60 node -e '
    const { chromium } = require("@playwright/test");
    (async () => {
      // the headless shell (default launch) and the full browser (tests that pass executablePath(), Lighthouse)
      for (const [name, opts] of [["headless shell", {}], ["full browser", { executablePath: chromium.executablePath() }]]) {
        const browser = await chromium.launch({ ...opts, timeout: 20000 });
        const page = await browser.newPage();
        await page.setContent("<span>متجر Store</span>");
        const width = await page.locator("span").evaluate(el => el.getBoundingClientRect().width);
        if (!(width > 0)) throw new Error(name + " laid out no text");
        console.log("chromium " + browser.version() + " (" + name + ") starts");
        await browser.close();
      }
    })().catch(e => { console.error(String(e.message || e)); process.exit(1); });
  ' || return 1
  # The suites lay out Arabic pages: without any Arabic font the text is measured as empty boxes.
  [ -n "$(fc-list :lang=ar family)" ] || { echo "no Arabic system font"; return 1; }
}

installed=0
for attempt in 1 2; do
  timeout -k 10 "$BROWSER_SECONDS" npx playwright install chromium && { installed=1; break; }
  echo "browser download failed or timed out (attempt $attempt/2)"
done
[ "$installed" = 1 ] || { echo "::error::Chromium could not be downloaded"; exit 1; }
browser_works && exit 0

echo "::warning::Chromium does not work with this image's packages; installing them with apt"
printf 'DPkg::Lock::Timeout "60";\nAcquire::Retries "2";\nAcquire::http::Timeout "10";\nAcquire::https::Timeout "10";\n' \
  | sudo tee /etc/apt/apt.conf.d/99ci-retry >/dev/null
for attempt in 1 2; do
  # `timeout` runs as ROOT, inside sudo: started by the runner user it may not signal apt-get, which then lived on and held
  # the dpkg lock against the next attempt (runs 45189579070, 48085976906). As root it ends the whole process group.
  sudo env "PATH=$PATH" timeout -k 10 "$APT_SECONDS" npx playwright install-deps chromium && browser_works && exit 0
  echo "system packages failed, timed out or did not help (attempt $attempt/2)"
  sudo dpkg --configure -a # an attempt ended in the middle of unpacking leaves dpkg half configured
done
echo "::error::Chromium is installed but does not start (see the messages above)"
exit 1
