#!/usr/bin/env bash
set -euo pipefail
npm ci --prefix ci/tools --ignore-scripts --no-audit --no-fund
for mod in @anomaly playwright-core; do
  ln -sT "$PWD/ci/tools/node_modules/$mod" "node_modules/$mod"
done
