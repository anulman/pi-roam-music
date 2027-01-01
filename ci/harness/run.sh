#!/usr/bin/env bash
set -euo pipefail
cd "${1:?plugin parent}"
[[ -d ${2:?built host}/apps/roam && ($3 == stock || $3 == target) ]]
: "${CHROMIUM_BIN:?provide Chromium}"
export QA_HOST="$3" PLAYWRIGHT_MODULE=playwright-core MUSIC_PLUGIN="$PWD/music" PI_ROAM_SHOTS="$(mktemp -d)/"
export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0
export npm_config_ignore_scripts=true npm_config_audit=false npm_config_fund=false npm_config_legacy_peer_deps=true
export npm_config_fetch_retries=0 npm_config_cache="$(mktemp -d)"
unset BADLOGIC_VOICE_REAL BADLOGIC_VOICE_REAL_URL
register=(--conditions=source --import @earendil-works/pi-roam/v1/testing/register)
set -x
node_modules/.bin/tsc -p ci/harness/tsconfig.json
node "${register[@]}" --test --test-force-exit ci/harness/routes.mjs
node --conditions=source --test --test-force-exit ci/harness/handback.mjs ci/harness/continuity.mjs
node ci/harness/captions.mjs
(cd audio; node test/browser-mixer.mjs; node test/browser-stream.mjs)
(cd music; PI_ROAM_BROWSER_TESTS=1 node "${register[@]}" --test --test-force-exit test/page.mjs)
node "${register[@]}" --test --test-force-exit --test-timeout=300000 ci/harness/manager.mjs
