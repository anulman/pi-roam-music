# Pi Roam Music

Play your own audio in Pi Roam. Choose files in your personal settings, then control playback from the music note beside the composer microphone. No account or API key is required for local files.

## Install

In Pi Roam 1.12, choose **Plugins → Add plugin** or run:

```sh
pi-roam plugin install https://github.com/anulman/pi-roam-music
```

For optional shared playback, install all three repositories by explicit HTTPS commit, not a branch, tag or folder. Use the following [Audio](https://github.com/anulman/pi-roam-audio) and [Voice](https://github.com/anulman/pi-roam-voice) commits with this Music release:

```text
https://github.com/anulman/pi-roam-audio@13129a9f853638f08755e7aa98219821d2ddc21b
https://github.com/anulman/pi-roam-voice@af98d1fd9483417f079e758fbfa9d61551abf99b
```

For Music use `https://github.com/anulman/pi-roam-music@FULL_COMMIT_SHA` with the exact commit you reviewed. Unpinned Music supports standalone playback. Installing a plugin grants it access to your Pi. Wait until calls are idle because plugin changes can disconnect open pages.

## Try it

1. Open your profile → **Music**. Choose **Choose files** or **Choose folder**. On iPhone, use **Files → Browse** and choose Dropbox or another synced folder. If needed, enable the storage app in Files first.
2. Select a track to play just that track. Or filter and sort the library, then use **Play** with the result count. Both actions replace the queue. If the browser blocks playback, tap **Play** again.
3. Return to chat. Tap the music note to open Now Playing and the queue. A green dot indicates playback. Closing this panel or Settings never revokes access or stops music. **Talk** pauses music for a conversation. Select **Resume** when you are ready. This is manual: it does not activate a microphone. **Pause** never starts a timer to resume music.
4. To switch providers or end the connection, select **Disconnect** in Music. Reloading clears playback and one-visit permissions. Only remembered Dropbox queues persist. Only a remembered Dropbox library can reconnect automatically.

In Settings and Now Playing, drag the scrubber or focus it and use the arrow keys. A paused seek changes where playback resumes. Seeking is unavailable during a load or audio interruption. A restored queue does not load audio to find a duration.

**Lock screen controls** is on by default where supported. Turn it off in Music for privacy. Your choice applies to this browser and Pi login. When enabled, track title (or filename), artist and album may appear on the lock screen and connected displays. Music sends no artwork or metadata requests. It yields to other Media Session metadata; browsers do not expose existing action handlers for inspection. Position and transport support varies, especially with shared Web Audio on iPhone. When the browser delivers the action, Pause retains the current position. On a running shared route, Play after a lock-screen Pause can resume the same FLAC track. You can also seek, including while paused, or skip to adjacent FLAC tracks while playing. Stop does not grant a resume. Return to Pi if the system handles the command itself or requires a tap. Turning this off clears Music’s own session information, not system-generated browser controls.

Your browser must support the codec. A file can be up to 64 MiB. With prepared Voice output, Music streams larger FLAC files from Dropbox or local files. Other tracks load as whole files. Music can prefetch one non-streaming track but does not prefetch during streaming. Foreground advances can reuse the same browser element and gain route. A slow connection can still cause a gap. A blocked or deferred start keeps the cue: tap **Play**. If loading times out, tap **Retry**.

**When Pi is in the background:** after Start Voice has prepared an output in this tab, a new authorized Play, saved-track Resume or queue Start request can use that same running output. The request expires after 10 seconds, including file loading. It cannot wake suspended audio, bypass Pause or retry a browser denial. While a shared track plays, an authorized Next or Previous request can switch to a supported FLAC in the queue. Native playback reuses the same element. Changing its source stops the previous track even if loading the replacement fails. At the natural end of a shared track Music can continue with the next supported FLAC on that same running route. There is no wraparound. If the next track cannot start, it stays cued for a tap. Other background replacements still require returning to Pi.

After a reload, restoring a library or chat permission never starts music. If a track is cued, bring that tab forward and tap **Play**. If Music deferred playback solely because the tab was hidden, you can also ask to play the cue again. Returning alone does nothing.

When a track has already played, Music can reuse its element for another selection or a replacement queue in the same connected tab. Browsers may still block it. See WebKit’s [gesture explanation](https://webkit.org/blog/6784/new-video-policies-for-ios/) and [per-element guidance for Safari on macOS](https://webkit.org/blog/7734/auto-play-policy-changes-for-macos/); neither guarantees iPhone background playback.

**Waiting for system audio** means a track already in progress is held on its original route. A short app switch can suspend the shared output or browser player’s ducking graph. For up to 12 seconds Music waits for the same route. Only a suspension tied to a real app switch can get one wake attempt on return to the foreground. A reported interruption never gets a forced wake. Ordinary focus, a restored queue or an isolated visibility event cannot start playback. No looping sound or background keepalive is used.

**Pause** or **Talk** cancels the hold. A native pause, call signal, closed route, track ending during a hold, expiry or observed drift over 250 ms leaves the track paused. Return and tap **Play** if prompted. If the playhead moved while output was held, Music keeps the checkpoint for a deliberate resume. A normal track finish while hidden cues the next selected entry without starting it. The agent sees `waitingForOutput` during a hold. No new Play or queue replacement is needed.

An interruption closes the native FLAC route. Other shared playback can briefly hold a suspended context after hiding with an active duplex session. Music does not resume a suspended shared context or ignore a system pause. A Pause action delivered to the lock screen integration while hidden is reported on return. This is return recovery, **not guaranteed background playback or listening**. The OS can freeze the page, mute input, pause output or end capture. Music neither requests a microphone nor changes the browser’s audio-session type. Voice has separate input controls. On return, check Voice’s input status before speaking again. Speech missed while the system suspended capture is not recorded or replayed.

## Lower music during speech

With a compatible Voice plugin, **Lower music during speech** starts on. To change this, open **Settings → Music → Voice playback**. The switch remembers both On and Off for this Pi login in this browser across reconnections, reloads and compatible updates. It is independent of Dropbox and agent permissions. On with “Ducking inactive” means the choice is saved but the route is unavailable. If the browser blocks audio, tap Play on the loaded track.

A Pi administrator can deliver an explicitly requested, short-lived On choice to a single person’s remembered Dropbox browser through the plugin’s private data directory. Only an unset choice is eligible. The plugin verifies the sole person and current connection. The one-time receipt reports storage success and speech integration status, never music details. It does not start playback, enable Voice, or grant agent access. If music is playing, pause it first so the browser never has to reroute a sounding track. Press Play or Resume yourself. With the option on, music continues at a reduced level while you or Pi speak. It returns smoothly after both are quiet. **Talk** still pauses until you choose Resume. Voice activity never sends Talk, Play or Resume. No agent pairing or metadata permission is needed.

This requires **Voice Activity v1**. Voice owns its audio session. Music never changes its type or accesses the microphone. Without the registry, manual controls still work.

On Roam 1.12, a page hold reads `badlogic.voice/activity` v1 via `useRegistry`. Its value has two booleans, `userSpeaking` and `agentSpeaking`. Either lowers Music’s own Web Audio gain to 20% with a 12 ms time constant. After both have been quiet for 350 ms, gain returns to unity with an 85 ms time constant. The flags can overlap and remain true without repeated updates. A missing registry restores normal gain. No audio or text passes through the registry.

## Prepare Voice output (optional)

Connect a library, then tap **Start Voice** in the foreground in the same tab. No additional setup is needed for the matching releases. Installation alone never starts playback or grants library or chat access. **Prepare music when I start Voice** under **Voice playback** starts on and remembers this browser and Pi login. Starting Voice still uses its normal microphone permissions. Music never opens the mic. No library track starts or loads at preparation. The explicit tap can play up to 125 ms of generated silence on the browser element, paused as soon as playback begins. No loop or background keepalive. A later authorized playback request can use that element on the running output. The browser may allow later source changes on that exact element. This is not a guarantee of sound, a new agent permission or a persistent audio session.

Music contributes a client to the optional `anulman.audio/clients` v2 registry using Roam 1.12. The contribution is an inert marker naming the Audio and Voice pins. Music checks both installed HTTPS revisions before binding its receiver through a separate client inbox for this Git source. Voice independently registers as an output provider. These checks route access between trusted plugins on the same page, not a sandbox. Registry availability in Settings is not proof of permission, a prepared output or a matching revision. Only Pi Audio receives the playback context. Music gets revocable track methods, not microphone data. Stopping Voice, disabling the switch, an interruption or an unsupported track can leave music cued. Tap **Play** in the foreground for the independent browser player.

**Native FLAC trial.** With matching Audio and Voice, Start Voice prepares one browser audio element in a same-origin frame. The element feeds the shared output through a gain control for speech ducking. Music uses the frame's Media Session for music controls. Voice keeps its microphone control in the parent page. This requires a secure context, service workers, native FLAC decoding and a running shared output. The operating system decides which controls it delivers, especially while locked. A suspended output or page can interrupt streaming.

The browser registers a service worker only under the Music plugin's `stream/` path. It serves audio only to the requesting player frame. The worker has no persistent playback grants or media cache. It asks the frame for bytes from the current track; it never receives Dropbox credentials. The Pi server serves the empty frame and worker script, not music. Disconnect or turn off shared output to release the frame and request worker removal.

Each Dropbox request selects the file revision and requires a matching 206 response with an exact Content-Range. Local files use slices. Each read is at most 256 KiB. The initial allowance is 2 MiB and refills during playback. Seeking allows up to 8 MiB for the browser to locate FLAC frames. Reads can overlap on retries. Pausing need not discard already-buffered media. A revoked source cannot serve new bytes. A seek that stays pending for 12 seconds stops the track rather than continuing to fetch indefinitely.

Whole-file Voice decoding retains the 32 MiB encoded and 64 MiB decoded limits for ordinary FLAC and simple mono/stereo PCM WAV. These limits do not cap the browser decoder’s temporary allocations. Use trusted files. Server libraries still use whole-file playback.

## Browse and queue

**Remembered Dropbox only, starting in 0.6.0:** Wait for **Queue saved in this browser** before removing Music. The encrypted local snapshot survives normal reload, remount, removal and reinstall in the same browser profile, Pi origin, login and Dropbox authorization. It keeps ordered file IDs, revisions and sizes (including duplicates), selected occurrence and a best-effort playhead checked about every five seconds and on pause. It never stores playback intent, agent handles, names, paths or file data. On restore only unchanged files still listed are cued. Missing selections lose their position. Seek happens on a fresh playback request, not during restore. Unexpected shutdown can lose recent edits or seconds. Older in-memory queues cannot be migrated.

**Clear queue** clears the saved list. **Forget Dropbox** also removes its local device key and snapshot. Revoking agent access does not erase your queue. A new authorization, browser storage loss or a different person cannot restore it. Conflicting tabs do not merge: if a save loses the revision check, reload that tab before editing again. Files, folders, servers and one-visit connections stay in memory only.

Search across names, file types, available tags and selected folder labels. If the first search finds nothing, it tries similar spellings. **Filter and sort** narrows matches and orders them by album, disc and track when known, or by title or artist. Tag coverage varies. The local picker examines the first 64 KiB of up to 512 MP3 or FLAC files for common ID3v2 and FLAC tags. Dropbox uses file and folder labels without downloading the collection. Server libraries use available provider metadata.

**Replace queue** stages the matches without starting. **Add to queue** appends them. Use **+** beside a track to append one, or **Next** beside it to insert it after the current track. With nothing playing, insertions go to the front. Each edit can add up to 100 tracks, up to 1,000 queued. In **Queue**, move rows with the arrows, remove with ×, clear the list or start from any row. Removing the current track stops playback. The player stops at the end of the queue. Skipping while paused or talking changes the selected track but waits for Play or Resume.

## Connect directly

- **Dropbox**: [Set up read-only authorization](providers/cloud/README.md). You need your own public app key, not a client secret. Use App folder access only. Dropbox creates the app folder automatically. If Dropbox shows Full Dropbox access, cancel: that key would list the whole account. No key? Use **Choose files** instead.
- **Navidrome, Jellyfin or Plex**: [Prepare a personal server](providers/servers/README.md). The Pi operator first allows the server's exact HTTPS origin. Direct browser access requires CORS.

The plugin uses no Spotify APIs. Only choose recordings you have permission to play.

## Remember Dropbox

In **Music → Dropbox**, enter the public App folder key and check **Remember Dropbox in this browser** before Continue. Even if you used the old version, authorize once with a new Dropbox code: older short-lived grants cannot be upgraded. Remember is off by default. It requests offline access with the same read-only scopes. On approval the connection is saved before listing files, so **Reconnect Dropbox** can retry after a network error without another code. **Refresh Dropbox** updates even a populated library, drops unavailable revisions from the queue and keeps remaining tracks in their selected order.

When you open Music or a composer on the same Pi login and browser after a reload or compatible plugin update, the remembered library restores. Nothing plays. Your saved queue returns cued, never playing. Remembering Dropbox alone never grants agent access. **Disconnect** ends this tab's session until reload. **Forget Dropbox** stops restoring and clears the saved connection. It does not revoke the provider grant: to revoke it, remove the app from Dropbox's connected apps as well.

One remembered browser per person. Use a trusted, private browser profile. Pi's person-only `MyPreferences` holds an AES-GCM encrypted record, not raw credentials. Only this browser profile holds the non-exportable Web Crypto key in IndexedDB. No access tokens, one-time codes or PKCE verifiers are saved. This protects against an isolated preference or device-key copy, not malicious same-origin code or someone using your signed-in browser. Clearing site data, switching browser profiles or origins, private browsing, or provider revocation can require authorization again. A Pi backup alone cannot restore the device key. Replacing the saved browser removes the previous record; a disconnected client can retain its active session until it reconnects or its Dropbox access expires.

## Ask the agent

On a single-person Pi, connect a library and return to a trusted chat. Open **Settings → Music → Access for this chat** and select **Allow music access**. This one choice lets the main agent control playback, search and see limited metadata, and inspect and edit your queue. Names, tags, immediate folder labels, file names, counts and queue information may reach the model and stay in chat history. File contents and provider credentials are never returned by the tools. Old control-only permissions do not carry over.

By default this lasts only for the current visit. With a remembered Dropbox library you can first check **Remember for this chat and Dropbox connection on this browser**. One saved chat per browser profile and person. Restore requires the same Pi, person, browser profile, session, conversation and Dropbox authorization. It does not issue searches, replay commands or start playback. A second person on the Pi disables agent access. Only one tab can control a conversation and only one conversation can control a tab at a time.

Use **Revoke music access** in Settings → Music or **Revoke remembered music access** in Music. This ends sharing and agent control, not your Dropbox connection or an already playing queue. To stop playback and clear the queue, disconnect. Revoke cannot remove messages already sent. If revocation cannot be confirmed, close other tabs and check the connection to Pi.

Ask by text or voice for a uniquely named track, a filtered album in track order, or queue changes. A tool acknowledgment means delivery, not proof of sound. No second microphone or transcript inspection. Each grant permits 24 search/queue requests and up to 100 new track handles. Handles expire on reconnect; the same track can count again. Reloading or a compatible upgrade does not reset saved limits. The local page slot stores a receipt and scope identifiers. Pi's plugin-owned SQLite ledger keeps only hashes, counters and revocation status, never queries or library contents.

## Installation and verification

Original MIT plugin, distributed from the Pi Speech Music 0.9.1 sources for Pi Roam 1.12.0. No runtime npm dependencies. Uses `preferenceSection`, `composerPart`, `Http`, `RolePersons`, Chord remotes and the main worker's `HarnessPlugins` extension. Tested against the Pi-distributed 1.12.0 API, Node 26.15.1. No host files are patched.

Installing a source in **Plugins → Add plugin** affects the whole Pi, not just one workspace. Wait until calls are idle: applying web changes remounts every open page. Reload after installation to get the new content policy. This permits `blob:` audio and connections to the Dropbox API and content hosts. It does not allow third-party scripts. Selected files and plaintext credentials stay in the browser; Dropbox receives its own authorization requests. Other trusted same-origin plugins share the page's privileges. Provider requests go to the selected provider. Don't enter credentials in chat. The player does not persist the library or audio. Shared tool results are subject to conversation retention.

To remove the saved preference before rolling back, revoke remembered music access and select Forget Dropbox first. Otherwise the encrypted record can be used again by a compatible release. To roll back, disconnect in Music, revoke provider access if needed, then remove the source from Plugins and reload. No database migration is needed.

For a development checkout run `npm install --ignore-scripts`, `npm run check`, `npm test`, `npm run test:tear` (Bun on PATH) and `VOICE_PLUGIN="$VOICE_CHECKOUT" npm run test:page` with Node 26.15.1 or newer. For the browser test, set `CHROMIUM_BIN` if Chromium isn't on the default path and optionally `MUSIC_SHOTS` to a private screenshot folder. Tests use synthetic fixtures, a scripted model, isolated Roam servers and simulated audio events. They don't certify live accounts, Vivaldi or physical iPhone audio routing.

Run `npm run test:duck` with `VOICE_BASELINE` and `VOICE_PLUGIN` pointing to isolated stock and activity-enabled Voice mode sources to exercise all three compatibility cases. Without those inputs the test covers absence only. It uses a real Chromium Web Audio graph with simulated media transport, synthetic flags and an offline signal. No microphone, external media or account is needed.

Optional browser fixtures use Playwright and esbuild. Point `AUDIO_PLUGIN` at a compatible Audio checkout, `SILENT_FLAC` at short generated silence and `SILENT_LONG` at generated silence exceeding the decoded size limit. Do not run tests against personal media or accounts.

## Optional diagnostics

For chat-controlled diagnostics, install [Pi Roam Debug](https://github.com/anulman/pi-roam-debug) using this exact source:

`https://github.com/anulman/pi-roam-debug@7ad8ef781efb3ca99be24cf2b8264eb5d5d4ddc3`

Collection is off by default. Ask the assistant to turn on debug mode, reproduce the issue, then ask it to read the events. The local buffer rolls over after three minutes. Events read into chat may remain in the conversation after collection stops.

Music works without Debug. When Debug is absent, Pi Roam reports the optional `anulman.debug.catalog` contribution as `registry_undeclared` on the server and ignores it. This does not prevent music commands or grant access to the library.
