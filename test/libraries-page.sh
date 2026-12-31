#!/bin/bash
# Disposable testServer only. Usage and limitations: test/libraries-page.md
set -eu
umask 077
: "${CHROMIUM_BIN:?Point at a local headless Chromium executable}"
: "${1:?Pass the local Audio git mirror}"
: "${2:?Pass the local Music git mirror}"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0
audio=$(cd "$1" && pwd -P)
music=$(cd "$2" && pwd -P)
apin=$(git -C "$audio" rev-parse HEAD)
mpin=$(git -C "$music" rev-parse HEAD)
cd "$(dirname "$0")/.."
echo "Audio $apin Music $mpin"
work=$(mktemp -d "${TMPDIR:-/tmp}/music-page.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/bin" "$work/home" "$work/tmp"
# Roam looks for a package manager beside process.execPath before looking in PATH.
cp "$(node -p process.execPath)" "$work/bin/node"
cat >"$work/bin/browser" <<'BROWSER'
#!/bin/sh
exec "$TEST_BROWSER" '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1' --proxy-server=http://127.0.0.1:1 --mute-audio "$@"
BROWSER
# Fixture for the mandatory install step. No package manager or runtime dependencies.
cat >"$work/bin/check-manifest" <<'CHECK'
#!/usr/bin/env node
const fs = require('node:fs');
const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ['install','--omit=dev','--legacy-peer-deps','--ignore-scripts','--no-audit','--no-fund']);
assert.equal(process.env.GIT_ALLOW_PROTOCOL, 'file');
const file = fs.readFileSync('package.json');
const p = JSON.parse(file);
assert.ok(p.name === 'pi-audio' || p.name === 'pi-roam-music');
assert.deepEqual(file, fs.readFileSync(process.env[p.name === 'pi-audio' ? 'QA_AUDIO' : 'QA_MUSIC']+'/package.json'));
for (const key of ['dependencies','optionalDependencies','bundleDependencies','bundledDependencies','workspaces']) assert.equal(p[key],undefined);
assert.deepEqual(p.peerDependencies,{'@earendil-works/pi-roam':'^1.12.0'});
fs.appendFileSync(process.env.TMPDIR+'/validated', p.name+'\n');
CHECK
chmod +x "$work/bin/browser" "$work/bin/check-manifest"
ln -s check-manifest "$work/bin/npm"
env -i HOME="$work/home" TMPDIR="$work/tmp" USER=trial PATH="$work/bin:/usr/bin:/bin" LANG=en_US.UTF-8 \
 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0 \
 TEST_BROWSER="$CHROMIUM_BIN" CHROMIUM_BIN="$work/bin/browser" PI_ROAM_SHOTS="$work/tmp" \
 MUSIC_TEST_COMPRESSED="${MUSIC_TEST_COMPRESSED:-}" EXPECT_UNSUPPORTED="${EXPECT_UNSUPPORTED:-}" \
 PROBE_LINK=1 QA_MUSIC="$music" QA_AUDIO="$audio" GIT_CONFIG_COUNT=2 \
 GIT_CONFIG_KEY_0="url.file://$audio.insteadOf" GIT_CONFIG_VALUE_0=https://github.com/anulman/pi-roam-audio \
 GIT_CONFIG_KEY_1="url.file://$music.insteadOf" GIT_CONFIG_VALUE_1=https://github.com/anulman/pi-roam-music \
 MUSIC_TEST_PIN="$mpin" AUDIO_TEST_PIN="$apin" \
 node ${ROAM_SOURCE:+--conditions=source} --import @earendil-works/pi-roam/v1/testing/register --test --test-force-exit test/libraries-page.mjs
printf 'pi-audio\npi-roam-music\n' | cmp - "$work/tmp/validated"
