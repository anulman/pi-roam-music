#!/usr/bin/env bash
set -euo pipefail
host=${1:?stock or target}
[[ $host == stock || $host == target ]]
export MUSIC_PLUGIN="$PWD/music" GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file
export PATH="$PWD/ci/tools/node_modules/.bin:$PATH"

case ${2:?checks, tests or tears} in
  checks)
    for plugin in audio voice music; do
      node host/apps/roam/dist/pi-roam.js plugin check "$plugin"
      node_modules/.bin/tsc --noEmit -p "$plugin"
    done
    if [[ $host == target ]]; then
      node_modules/.bin/tsc --noEmit -p devices
    else
      report=$(mktemp)
      if ! node_modules/.bin/tsc --pretty false --noEmit -p devices > "$report" 2>&1; then
        cat "$report"
        pattern="^(devices/)?worker.ts\\([0-9]+,[0-9]+\\): error TS2694: Namespace .* has no exported member 'AcceptedSubmission'\\.$"
        grep -Eq "$pattern" "$report"
        if grep -Evq "$pattern" "$report"; then exit 1; fi
        echo '::warning::Devices does not compile on stock. AcceptedSubmission requires a newer host API.'
      fi
    fi ;;
  tests)
    for plugin in audio devices music voice; do (
      cd "$plugin"
      case $plugin in
        audio) files=(test/*.test.mjs) ;;
        music)
          files=(test/*.test.ts providers/*/*.test.ts commands/test.mjs test/library-panel.mjs)
          if [[ $host == target ]]; then files+=(test/seek-origin.mjs); fi ;;
        *) files=(test/*.test.ts) ;;
      esac
      node --conditions=source --import @earendil-works/pi-roam/v1/testing/register \
        --test --test-force-exit --test-concurrency=1 --test-timeout=180000 "${files[@]}"
    ); done ;;
  tears)
    for plugin in audio music; do
      npm --prefix "$plugin" run test:tear --ignore-scripts
    done ;;
  *) exit 2 ;;
esac
