# Pi Roam Music

Play your own audio in Pi Roam. Choose files in your personal settings, then control playback from the music note beside the composer microphone. No account or API key is required for local files.

## Install

In Pi Roam 1.12, choose **Plugins → Add plugin** or run:

```sh
pi-roam plugin install https://github.com/anulman/pi-roam-music
```

Install [Audio](https://github.com/anulman/pi-roam-audio) to stream tracks from your local library, Dropbox or a personal server and use native playback controls. Voice is optional. With no Voice or with stock Voice, use **Play**. For shared playback and speech ducking, use the matching [Voice build](https://github.com/anulman/pi-roam-voice) instead of stock Voice. Install by exact HTTPS commit:

```text
https://github.com/anulman/pi-roam-audio@cdeeb0dce24cd87672dad4729e1c41e4d177e425
https://github.com/anulman/pi-roam-voice@a918b05be50205d8978c5ebfc68da14eaee3d416
```

For Music use `https://github.com/anulman/pi-roam-music@FULL_COMMIT_SHA` with the exact commit you reviewed. When Audio is absent, you can still play a selected local file manually in the foreground. Music does not switch to a second player if Audio is disabled, incompatible or disconnected. Installing a plugin grants it access to your Pi. Wait until calls are idle because plugin changes can disconnect open pages.

## Choose an output

With matching Audio installed, opening the music note checks available speakers. It doesn’t start playback or ask for microphone access. Expand **Audio output** to see the devices your browser exposes. During playback, choose an available speaker or use **Open system picker** if offered. **Requested** means the browser accepted the request, not that sound reached the device. If names are hidden or choices are disabled, use the system’s audio controls. You can always leave the output unchanged.

When you’ve allowed music access for this chat, you can ask for a **Play** button in the conversation. The button needs a nonempty, idle or paused queue and a tap in this tab. If you change the queue or revoke access, an old button can’t start a different selection.

## Try it

1. Open your profile → **Music**. Choose **Choose files** or **Choose folder**. On iPhone, use **Files → Browse** and choose Dropbox or another synced folder. If needed, enable the storage app in Files first.
2. Select a track to play just that track. Or filter and sort the library, then use **Play** with the result count. Both actions replace the queue. If the browser blocks playback, tap **Play** again.
3. Return to chat. Tap the music note to open Now Playing and the queue. A green dot indicates playback. Closing this panel or Settings never revokes access or stops music. **Talk** pauses music for a conversation. Select **Resume** when you are ready. This is manual: it does not activate a microphone. **Pause** never starts a timer to resume music.
4. To switch providers or end the connection, select **Disconnect** in Music. Reloading clears playback and one-visit permissions. Only remembered Dropbox queues persist. Only a remembered Dropbox library can reconnect automatically.

In Settings and Now Playing, drag the scrubber or focus it and use the arrow keys. A paused seek changes where playback resumes. Seeking is unavailable during a load or audio interruption. A restored queue does not load audio to find a duration.

**Lock screen controls** is on by default where supported. Turn it off in Music for privacy. Your choice applies to this browser and Pi login. When enabled, track title (or filename), artist and album may appear on the lock screen and connected displays. Music sends no artwork or metadata requests. Audio owns native controls. Delivered actions can pause, resume, seek and navigate the queue. Turning this off clears track details published through Audio, not browser-generated controls.

Audio requires a secure page and browser support for the codec. For local files, Audio opens the selected file directly. Personal servers load one file per selection, up to 64 MiB. This experimental Dropbox player supports FLAC only and requires a compatible MediaSource or ManagedMediaSource implementation. Music requests each range by file revision and checks the returned byte range, up to 256 KiB per read. Slow connections can cause gaps.

**While Pi is in the background:** a fresh authorized Play, Resume or queue Start can use a running shared route. The player can continue to the next track at the natural end. A suspended shared clock pauses playback but retains the selection, position and controls. The clock returning alone never starts music. A delivered native Play can arrive before or after the clock runs again. Stop, loss of permission or an interruption can end the route. Browsers and operating systems decide which actions reach Audio, especially on locked devices.

## Lower music during speech

With a compatible Voice plugin, **Lower music during speech** starts on. To change this, open **Settings → Music → Voice playback**. The switch remembers both On and Off for this Pi login in this browser across reconnections, reloads and compatible updates. It is independent of Dropbox and agent permissions. On with “Ducking inactive” means the choice is saved but the route is unavailable. If the browser blocks audio, tap Play on the loaded track.

A Pi administrator can deliver an explicitly requested, short-lived On choice to a single person’s remembered Dropbox browser through the plugin’s private data directory. Only an unset choice is eligible. The plugin verifies the sole person and current connection. The one-time receipt reports storage success and speech integration status, never music details. It does not start playback, enable Voice, or grant agent access. If music is playing, pause it first so the browser never has to reroute a sounding track. Press Play or Resume yourself. With the option on, music continues at a reduced level while you or Pi speak. It returns smoothly after both are quiet. **Talk** still pauses until you choose Resume. Voice activity never sends Talk, Play or Resume. No agent pairing or metadata permission is needed.

Music uses the two speech flags in `badlogic.voice/activity` v1. On a shared route Audio targets 20% gain while either speaker is active and restores normal gain after both are quiet for 350 ms. Activity carries no audio or text. Music never infers speech from Voice mode being on.

## Prepare Voice output (optional)

With matching builds, **Prepare music when I start Voice** starts on. Your browser remembers this choice per Pi login. After you connect a library, tap **Start Voice** to share playback. If music is idle, Audio can play a short silent primer without loading a track. If a track is already playing, Audio can connect that player to the shared output. Turn off preparation before starting Voice to keep playback separate. Music never opens a microphone.

Music gives the verified Pi Roam Audio driver display labels and revocable access to the selected queue entry and its neighbors. During playback, Audio can read one page of up to 256 KiB for each adjacent FLAC entry. Only the selected track plays. Audio owns the single main-window player and its Media Session. Local files, personal server tracks and supported Dropbox FLAC streams need no plugin worker or host extension. Provider credentials remain in Music. The Pi server never receives media. These checks govern access among trusted plugins on the same page. They do not sandbox plugins.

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

If the page loses its connection to Pi, chat control ends. A muted Voice session may keep an existing player paused in this tab. Track reads stop during the gap. Remembered Dropbox playback needs the same uninterrupted library authorization, and an agent-started track also needs the same chat grant. Reconnecting never presses Play. On reconnect, Music rechecks remembered access before accepting new commands. A one-visit grant does not reconnect. If a command failed during the outage, ask again after the connection returns.

Use **Revoke music access** in Settings → Music or **Revoke remembered music access** in Music. This ends sharing, agent control and agent-started playback. It does not disconnect Dropbox or erase the queue. To stop playback and clear the queue, disconnect. Revoke cannot remove messages already sent. If revocation cannot be confirmed, close other tabs and check the connection to Pi.

Ask by text or voice for a uniquely named track, a filtered album in track order, or queue changes. A tool acknowledgment means delivery, not proof of sound. No second microphone or transcript inspection. There is no cumulative search or queue allowance. Each response shows at most 20 tracks. Ask for specific music, not a library inventory. Music keeps temporary IDs for the 1,000 most recently shown tracks. Older IDs expire, as do all IDs on reconnect. An expired ID cannot target another track.

Existing valid saved permissions work even if the previous allowance ran out. If you still see `budget`, update Music on the server and reload the page. No need to grant access again. The local page slot stores a receipt and scope identifiers. Pi's plugin-owned SQLite ledger keeps only hashes, unused legacy counters and revocation status, never queries or library contents.

## Installation and verification

Original MIT plugin, distributed from the Pi Speech Music 0.9.1 sources for Pi Roam 1.12.0. No runtime npm dependencies. Uses `preferenceSection`, `composerPart`, `Http`, `RolePersons`, Chord remotes and the main worker's `HarnessPlugins` extension. Tested against the Pi-distributed 1.12.0 API, Node 26.15.1. No host files are patched.

Installing a source in **Plugins → Add plugin** affects the whole Pi, not just one workspace. Wait until calls are idle: applying web changes remounts every open page. Reload after installation to get the new content policy. This permits `blob:` audio and connections to the Dropbox API and content hosts. It does not allow third-party scripts. Selected files and plaintext credentials stay in the browser; Dropbox receives its own authorization requests. Other trusted same-origin plugins share the page's privileges. Provider requests go to the selected provider. Don't enter credentials in chat. The player does not persist the library or audio. Shared tool results are subject to conversation retention.

To remove the saved preference before rolling back, revoke remembered music access and select Forget Dropbox first. Otherwise the encrypted record can be used again by a compatible release. To roll back, disconnect in Music, revoke provider access if needed, then remove the source from Plugins and reload. No database migration is needed.

For a development checkout run `npm install --ignore-scripts`, `npm run check`, `npm test`, `npm run test:tear` (Bun on PATH) and `npm run test:page` with Node 26.15.1 or newer. For the browser test, set `CHROMIUM_BIN` if Chromium isn't on the default path and optionally `MUSIC_SHOTS` to a private screenshot folder. Tests use synthetic fixtures, a scripted model, isolated Roam servers and simulated audio events. They don't certify live accounts, Vivaldi or physical iPhone audio routing.

## Optional diagnostics

For chat-controlled diagnostics, install [Pi Roam PlugDebug](https://github.com/anulman/pi-roam-plugdebug) using this exact source:

`https://github.com/anulman/pi-roam-plugdebug@49a9924f6a4e414c17d8ce65f199993329347e64`

Collection is off by default. Ask the assistant to turn on debug mode, reproduce the issue, then ask it to read the events. The local buffer rolls over after three minutes. Events read into chat may remain in the conversation after collection stops.

Music works without PlugDebug. When PlugDebug is absent, Pi Roam reports the optional `anulman.debug.catalog` contribution as `registry_undeclared` on the server and ignores it. This does not prevent music commands or grant access to the library.

For authorized Dropbox playback, `music.range.current-*`, `prefetch-*` and `warm-*` distinguish direct active-track reads, same-track decoded lookahead and adjacent head warming. `request` is an authorized fetch attempt, `response` a successful HTTP response, `body` entry into body consumption after header checks, and `validated` the complete, exact range. `abort` and `failed` are distinct. These first-occurrence codes repeat at most once per three minutes. `music.more.validated` reports repeated non-warm completions at most once per 30 seconds. No metadata scans, range values, filenames, headers or credentials are included. Read promptly: PlugDebug returns the most recent 96 events and may omit earlier markers.

This experimental build lets Audio prepare a Voice-only player even before a library is available when shared output is enabled. While backgrounded, Voice can use silent MP3 playback until the page returns or the user initiates music. No track, queue entry or library grant is created.

**Microphone privacy warning:** Headset mute and unmute both work without confirmation in Voice. A system reset can also unmute the microphone and transmit audio without a button press. Stop Voice before sensitive conversations. This experiment is not safe to rely on for privacy. The evidence comes from synthetic tests only. Do not use it with a real microphone.
