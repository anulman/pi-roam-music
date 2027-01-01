#!/usr/bin/env bash
# From a fresh workspace, build the real Pi Roam SDK and CLI used by the suites.
set -euo pipefail
case ${1:-} in
  stock) ;;
  target) echo 'Target host has no public source pin. Cannot substitute stock.' >&2; exit 1 ;;
  *) echo 'Usage: bash ci/host.sh stock' >&2; exit 2 ;;
esac
[[ $(node -v) == v26.15.1 ]]
[[ ! -e node_modules && ! -L node_modules ]]
mkdir host
(
  cd host
  git init -q
  git fetch -q --depth=1 --no-tags https://github.com/earendil-works/pi.git refs/tags/v1.12.0
  [[ $(git rev-parse 'FETCH_HEAD^{commit}') == 145f6b3a1f9239e82e587ad60a17290227ae1b55 ]]
  [[ $(git rev-parse 'FETCH_HEAD^{tree}') == c7f3243975e004348e8e9e9fb9fa6f6084110c14 ]]
  git checkout -q --detach FETCH_HEAD
  npm ci --ignore-scripts --no-audit --no-fund

  # Restore generated model metadata from the matching release, not live providers.
  archive=$(mktemp)
  trap 'rm -f "$archive"' EXIT
  curl -fsS https://registry.npmjs.org/@earendil-works/pi-ai/-/pi-ai-1.12.0.tgz -o "$archive"
  [[ $(openssl dgst -sha512 -binary "$archive" | openssl base64 -A) == 'JaQvaX24cTrreTFmMI9MvU2ISXCHlUe+S5NYRLhdjXkwpUEwUF8JWhNig3bqcZmQqWVj5Mvx+hMqkeWL28zSMw==' ]]
  tar -xzf "$archive" -C packages/ai/src/providers --strip-components=3 package/dist/providers/data
  for workspace in telemetry schema chord tui codemode mcp ai durable env agent; do
    node_modules/.bin/tsc -p "packages/$workspace/tsconfig.build.json"
  done
  cp -R packages/ai/src/providers/data packages/ai/dist/providers/
  cd apps/roam
  node --conditions=source -e 'await import("@earendil-works/pi-roam/v1/testing")'
  npm run build
  node -e 'import("@earendil-works/pi-roam/v1/testing")'
  test -s dist/pi-roam.js
  git diff --exit-code HEAD -- :/
)
ln -s host/node_modules node_modules
