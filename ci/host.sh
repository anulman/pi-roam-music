#!/usr/bin/env bash
# From a fresh workspace, build the real Pi Roam SDK and CLI used by the suites.
set -euo pipefail
case ${1:-} in
  stock)
    repository=https://github.com/earendil-works/pi.git
    commit=145f6b3a1f9239e82e587ad60a17290227ae1b55
    tree=c7f3243975e004348e8e9e9fb9fa6f6084110c14 ;;
  target)
    repository=https://github.com/anulman/pi.git
    commit=c316cd38711c26c3ab8579c9030774b47941379f
    tree=12086c37a5b02e98c4f21f5054e5b9f76c3fbcf6 ;;
  *) echo 'Usage: bash ci/host.sh stock|target' >&2; exit 2 ;;
esac
[[ $(node -v) == v26.15.1 ]]
[[ ! -e node_modules && ! -L node_modules ]]
mkdir host
(
  cd host
  git init -q
  git fetch -q --depth=1 --no-tags "$repository" "$commit"
  [[ $(git rev-parse 'FETCH_HEAD^{commit}') == "$commit" ]]
  [[ $(git rev-parse 'FETCH_HEAD^{tree}') == "$tree" ]]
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
