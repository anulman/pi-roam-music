# Offline library browser test

Use a disposable checkout with a previously built, pinned Roam test environment, Node 26.15.1+, Git, Bash and a local Chromium headless shell. No package installation. No user profiles, credentials, media folders or live servers. Run serially, each time with two trusted local Git mirrors at matching commits (the Music `output-pins.ts` must name the Audio SHA). The Music checkout under test must contain this test and the same library contract as the mirror. Set `ROAM_SOURCE=1` only for source-conditions builds.

```sh
CHROMIUM_BIN=/absolute/path/to/chrome-headless-shell \
  test/libraries-page.sh /absolute/path/to/audio /absolute/path/to/music
```

This tests the unmodified host's manager on an ephemeral `openPage` server. Git only accepts the `file` protocol and resolves both canonical source labels through temporary local URLs. The compulsory dependency step is a **test double**: a zero-runtime-dependency manifest validator, not npm. It accepts only these two manifests and the expected install flags. It does not prove real dependency installation or live source availability. A private home and Chromium profile are discarded. Provider calls use in-process synthetic responses, never follow the authorization link. The test uses muted silent synthetic PCM and no Voice, chat grants or real output hardware. Keep real media and credentials out of the harness.

Optional: `MUSIC_TEST_COMPRESSED` names a synthetic-only directory with `cbr-large.mp3` (2240s) and `aac-large.m4a` (2020s). Use generated stereo test noise at 44.1 kHz, CBR MP3 256 kbps and AAC-LC 320 kbps (ordinary MP4 with tail index), both over 64 MiB. With previous Audio set `EXPECT_UNSUPPORTED=1` to verify Play is disabled instead of whole-file fallback. With matched new Audio omit that switch to require native playback progress and bounded reads for both.
