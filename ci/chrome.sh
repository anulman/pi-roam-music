#!/usr/bin/env bash
set -euo pipefail
cd "$RUNNER_TEMP"
version=145.0.7632.6
curl --fail --max-time 90 -o chrome.zip "https://storage.googleapis.com/chrome-for-testing-public/$version/linux64/chrome-headless-shell-linux64.zip"
unzip -q chrome.zip
browser="$PWD/chrome-headless-shell-linux64/chrome-headless-shell"
"$browser" --version | grep -F "$version"
echo "CHROMIUM_BIN=$browser" >> "$GITHUB_ENV"
