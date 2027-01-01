#!/usr/bin/env bash
set -euo pipefail
npm ci --prefix ci/tools --ignore-scripts --no-audit --no-fund
for mod in @anomaly playwright-core; do
  ln -sT "$PWD/ci/tools/node_modules/$mod" "node_modules/$mod"
done
node node_modules/playwright-core/cli.js install chromium --only-shell
shell=$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f -name chrome-headless-shell -print -quit)
test -x "$shell"
echo "CHROMIUM_BIN=$shell" >> "$GITHUB_ENV"
