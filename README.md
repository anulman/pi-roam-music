# Pi Roam Music

On your phone, put on headphones, open Pi Roam and play an album from Files. Stay in chat to pause it or scrub back a verse from the music note beside the composer. Local files need no music service account, API key, microphone or library grant to chat. Check your phone’s output first: **System default** doesn’t confirm your headphones are connected.

## Constellation

- [Music](https://github.com/anulman/pi-roam-music#getting-started) — start here for setup, your library and the queue.
- [Audio](https://github.com/anulman/pi-roam-audio) — runs the browser player. Its adapter contract is the architecture reference.
- [Voice](https://github.com/anulman/pi-roam-voice) — sends speech as chat messages and reads replies aloud.
- [Devices](https://github.com/anulman/pi-roam-devices) — counts connected browser profiles and helps match a request to its page.
- [PlugDebug](https://github.com/anulman/pi-roam-plug-debug) — collects short event timelines on request for compatible plugins.

In Pi Roam’s Docs tools, read the installed READMEs by name: `anulman.music`, `anulman.audio`, `badlogic.voice`, `anulman.devices`, `anulman.debug`. The links above point to current guides, not install pins.

## Getting started

> **Background audio in this build:** When Voice is playing silence for a paused song, a [lock-screen Pause](#voice-playback) can resume music, even without a button press. Pause in Music or chat never does this. The earlier public Git recipe predates this change.
>
> **Microphone privacy:** If already headset-muted when music gives way to silence or when silence starts with unknown page visibility, tap **Unmute** in Voice. Elsewhere, a system reset can still look like a headset press and transmit without one. **Restore** can start Voice unmuted. Stop Voice before sensitive conversations. Synthetic tests only; do not use this experiment with a real microphone.

Choose one path. You don’t need the whole set.

1. **Just talk:** Voice alone. Use the fork below **instead of** another `badlogic.voice`. See [speech setup](https://github.com/anulman/pi-roam-voice#the-speech-server) for the Global admin’s licence approval, the default 1.1 GB download and the remote server option. Speech goes to the configured service and transcripts become chat messages.
2. **Just listen:** Audio → Music. [Choose a file and press Play](#try-it). Start here to use your headphones without Voice.
3. **Listen and talk:** Audio → forked Voice → Music. On the shared route the music drops to 20% gain while you or Pi speak. Stock Voice doesn’t provide this integration. Test with synthetic input only; see the warning above.

## Install

**Earlier public Git recipe.** On Pi Roam 1.12.0, the owner adds trusted code for the whole Pi. Stop calls first: changes can reload everyone’s pages. In **Plugins → Add plugin**, enter just the lines for your path, one at a time, in order. Enable each, apply changes and reload all pages. Keep workers on matching builds. Remove in reverse order.

```text
https://github.com/anulman/pi-roam-audio@704584dee4007f264ae1009599e967ddd84e51f8
https://github.com/anulman/pi-roam-voice@d737dafb589db63af253861d014d691ce14cc78a
https://github.com/anulman/pi-roam-music@907c0e549f3247ea8d6e9f44841b387f43dbc936
```

These published revisions work together and predate the background changes described here. Use them as a set. Even a newer README-only commit can break a Git match. Use a secure browser page. Phone browsers can require a tap, suspend background playback or withhold headset and lock-screen actions. [Check your output](#choose-an-output) before playing.

### Package compatibility in this build

**Recovery candidate:** Test this Git build with [Audio](https://github.com/anulman/pi-roam-audio/commit/aeca8de45fba4cd54cee17b8521c598b1df4a02d) and [Voice](https://github.com/anulman/pi-roam-voice/commit/4dd96bf8576c78cb4ab392a22091ff9e528862a6) together. The npm packages below do not include these changes. Both earlier pairs remain supported.

These are source expressions for the earlier release, **not a publication announcement**. Check availability and the final Git pins in the release notes before switching. Do not combine the earlier public recipe with these packages.

| Plugin | npm source | Git alternative for the earlier release |
| --- | --- | --- |
| Audio | `npm:pi-roam-audio@^0.10.1` | `https://github.com/anulman/pi-roam-audio@f4e9bac7f928b3923b041078f13ee6dd0be7b796` |
| Voice (optional) | None | `https://github.com/anulman/pi-roam-voice@49a0a6ed735b0d79e64af597ae4ad8af9ded7e51` |
| Music | `npm:pi-roam-music@^0.18.1` | Full Music commit from the same release |
| Devices (optional) | `npm:pi-roam-devices@^0.1.1` | See [controls below](#which-controls-work-on-my-pi) |

Use one source per plugin, in the order shown. Audio and Music can both use npm, both use matching Git sources, or use one of each. Shared speech still needs the exact forked Voice commit. The playback checks look at the running sources, stable resolved versions (Audio 0.10.x and Music 0.18.x for npm) and matching adapter declarations, not just the requested range. A branch, folder, prerelease or matching name alone won’t work. Pi checks for updates; installation is manual.

### Updating from 0.18.0

Stop calls before updating and reload every page after applying changes. With npm, update Audio and Music before switching Git Voice to 0.4.0. Either npm patch can come first. The previous exact Git Audio (`deca06d73c538bb9718dcd39d530d0f59107c11f`) and Voice (`33ab9faf376a7246dff14fba5a1ce401edb202f8`) remain a supported pair with this Music. Either matched pair can use npm Audio 0.10.1 instead. Audio 0.10.0 with Music supports the previous Voice only. Music 0.18.0 does not support the new Git pair. Do not cross the previous and current Git pairs; mixed Git deployments may temporarily lose playback. For rollback use the previous pair together with Music 0.18.0 or its exact Git build (`c894836c929a02622910e48fd8981af72c9dc9ca`). Restore compatible service software separately, never old access grants.

Use Audio 0.10.1 and Music 0.18.1 (or their matched Git builds) for the private Dropbox reserve. Earlier adapters still support ordinary playback. Only the new managed recorder needs Audio 0.10.1 with Voice 0.4.0; older Audio permits file import in Voice alone.

### Which controls work on my Pi?

| Action | Stock 1.12.0 | Host with submission hooks, no Devices | Hooks + Devices |
| --- | --- | --- | --- |
| Music note: play, pause, seek | Yes | Yes | Yes |
| Chat: search, edit the queue, start a queue or play by title | Library grant | Library grant | Library grant |
| Chat: pause, talk, resume, untitled play or seek on this page | No | No | No library grant needed |
| Chat: next or previous on this page | No | No | Same-page library grant |

For the last two rows, **both** the host’s `SendProvenance` and `SubmissionAccepted` hooks and Devices are required. The Git option is below. Installing Devices on stock gives you the directory, not the hooks. See [the host candidate](https://github.com/anulman/pi-roam-devices#reproduce); this recipe doesn’t patch Pi.

```text
https://github.com/anulman/pi-roam-devices@b3633e5bd37620bb7fdafb6b5884ed0487e8ed43
```

“Resume” uses the exact selection, even a restored paused track. It never chooses a song. Keep one composer open on the listening page. Ask in a fresh signed-in message with Send access; the attachment, page and player must still match within 15 seconds. Don’t repeat an unconfirmed command without checking the player. Disconnect Devices to disable these page controls.

“Play a song by title” uses a separate [personal library grant](#allow-private-library-access) on a single-person Pi. The granted page can be elsewhere. Limited metadata can stay in chat. Revoke the grant separately in Music. Named libraries can’t be granted to chat. Voice is just another way to send a message, not proof of who spoke. [See examples and limits](#ask-the-agent).

### If playback is unavailable

Roam can offer to enable a dependency. It does not install Audio for you. If playback is unavailable, check that both plugins are enabled and match these sources, then reload. A matching plugin name alone does not grant access. Music never starts a second player. You can still manage sources, edit the queue and revoke access while Music is running without an Audio connection. After enabling Audio, press **Play** to restart playback.

If an administrator makes Music required, Roam also requires Audio. Install Audio before enforcing that policy. A missing required plugin can prevent startup.

Developers who need a different player can [pair a custom driver in a private build](./LOCAL-DRIVER.md). Stock Music does not accept arbitrary local plugins.

## Choose an output

Open the music note to check available speakers. This does not start playback or request microphone access. **Audio output** shows a speaker name only when the current renderer confirms a named destination. **System default** means the player has no verified name. It cannot tell you whether the system is using headphones. During playback, expand the row to choose a supported speaker or tap **Open system picker** where available. If your browser exposes neither, use the system’s audio controls. If restoring a previous speaker failed, select a speaker again and then press Play. Choosing a speaker never restarts playback.

Use **Play** on the player to start a new queue. A chat request without a title can resume the current selection, including a restored one; see [Ask the agent](#ask-the-agent).

## Try it

1. In your profile, open **Music → Music source → Files on this device** and choose files or a folder. On iPhone, use **Files → Browse** for Dropbox or another synced folder. Enable the storage app in Files first if needed. See [other sources](#connect-directly) for direct connections.
2. Return to chat and open the music note. With an empty queue, **Play library from start** queues your tracks in album order and starts playback. For larger libraries, **Play up to 100 supported tracks** limits this to the first batch. Neither action requires chat access. For a specific selection, [ask the agent](#ask-the-agent).
3. The music note shows the current track, timeline and queue. A green dot indicates playback. Closing the panel or Settings never revokes access or stops music. **Talk** pauses music for a conversation without activating a microphone. Choose **Resume** when ready. **Pause** never starts a timer to resume music.
4. To switch providers, select **Disconnect** in Music settings. Reloading clears playback and one-visit permissions. Of your private sources, only remembered Dropbox connections and their queues can restore.

Drag the scrubber or focus it and use the arrow keys. A paused seek changes where playback resumes. Seeking is unavailable during a load or audio interruption. A restored queue does not load audio to find a duration.

**Lock screen privacy:** Where supported, Audio publishes track title (or filename), artist and album to the operating system. These may appear on the lock screen and connected displays. This applies even if you previously turned lock screen controls off. No artwork or metadata requests are sent. Delivered actions can pause, resume, seek and navigate the queue.

Audio requires a secure page and browser support for the codec. For local files, Audio opens the selected file directly. Personal servers can [stream compatible FLAC](providers/servers/README.md#streaming-flac) in 256 KiB ranges, including tracks larger than 64 MiB. Other formats and whole-file fallbacks have a 64 MiB limit. On Safari, play large FLAC tracks before starting Voice in mixed libraries. If a format switch is blocked, stop Voice and select the track in the queue. The personal Dropbox player requires a format the installed Audio driver and browser can stream. Music requests each range by file revision and checks the returned byte range, up to 256 KiB per read. Slow connections can cause gaps.

Music asks Audio about the current browser and source. **Play library from start** omits tracks Audio reports as unsupported. Explicit queues retain those entries and label them. A local file may work even if the same format cannot stream from Dropbox. Try **Files on this device** for Dropbox tracks that won’t stream. Browser support is a hint, not a guarantee that every file in a container can decode.

When connecting to Plex with Audio available, Music prefers a playable lossless version of the same track using Plex’s format labels. Otherwise it uses Plex order among playable versions. No extra downloads are made to compare them. Search and explicit queues keep separate files separate.

**While Pi is in the background:** a fresh authorized Play, Resume or queue Start can use a running shared route. The player can continue to the next track at the natural end. A suspended shared clock pauses playback but retains the selection, position and controls. The clock returning alone never starts music. A delivered native Play can arrive before or after the clock runs again. Stop, loss of permission or an interruption can end the route. Browsers and operating systems decide which actions reach Audio, especially on locked devices.

**Changing a playing track by request:** For a new album or ordered list, search, inspect the queue revision, then use `replaceAndStart` with that revision and the ordered IDs. Only an explicit playback request should use this command. Ordinary `replace` stops playback without starting anything. A later `start` is independent and can be denied in the background.

A fresh request for a title or album can switch tracks on the same active, owned Voice output. This works with personal Dropbox ranges or directly selected files on their existing route. Bring Pi to the foreground for sources that need a separate download or format check before playback. If Audio cannot verify the running player, it declines the switch. After handoff the browser or source can still fail; Music does not retry or restart the previous track.

## Voice playback

With matching builds, **Start Voice** prepares shared audio automatically. Music never opens a microphone. Audio may play a short silent primer. While Voice is active and the page is hidden or its visibility is unknown, the same player can loop a silent MP3 after the last track, or while music is paused or stopped. A queued next track takes priority. Loading or stalled music keeps the player. Preparation never starts a music queue. Previous Off choices for preparation and speech ducking no longer apply.

Pausing before or after hiding the page keeps the song, position and owned media controls. Audio may release the stream, so Play can take longer or fail if the source is unavailable. A device may show playback or an advancing clock for silence, refuse the loop or withhold lock-screen controls. Stop **Voice** to end background silence. Returning to the foreground does not resume paused music.

**A lock-screen Pause can start music.** While the silent MP3 is actually playing for a paused song, either Play or Pause delivered through the owned media controls resumes that song. A system-generated Pause can do this without a button press. If the system has already paused or interrupted the player, Pause won’t resume it. Pause in Music or chat never acts as Play.

Stopping Voice ends the loop but leaves a paused song ready to resume. If your device offers **Stop** in its media controls, using it during private playback forgets the current song and position, not the queue, library or grants. **Clear queue** also removes the queue entries. Neither action stops Voice. **Talk** keeps the selection. **Cancel** while loading pauses rather than clearing it. If queue storage reports a failed save, an older selection may return on reload. It won't play automatically.

Music uses the two speech flags in `badlogic.voice/activity` v1. On a shared route Audio targets 20% gain while either speaker is active and restores normal gain after both are quiet for 350 ms. Activity carries no audio or text. Voice activity never sends Talk, Play or Resume.

Music gives the verified Pi Roam Audio driver display labels and revocable access to the selected queue entry and its neighbors. During playback, Audio can read one page of up to 256 KiB for each adjacent FLAC entry. Only the selected track plays. Audio owns the single main-window player and its Media Session. Local files, personal server tracks and supported Dropbox FLAC streams need no plugin worker or host extension. Provider credentials remain in Music. Legacy personal playback sends no recording to the Pi server. Named libraries use the [library relay](#named-libraries). If you [share a recording](#share-a-recording), Pi relays the requested bytes. These checks govern access among trusted plugins on the same page. They do not sandbox plugins.

## Private queue

**Remembered Dropbox only:** Wait for **Queue saved in this browser** before removing Music. The encrypted local snapshot survives normal reload, remount, removal and reinstall in the same browser profile, Pi origin, login and Dropbox authorization. It keeps ordered file IDs, revisions and sizes (including duplicates), selected occurrence, known seekable duration for that revision and a best-effort playhead checked about every five seconds and on pause. It never stores playback intent, agent handles, names, paths or file data. On restore only unchanged files still listed are cued. Missing selections lose their position. Restore never opens media. Playback uses the saved offset on a fresh request. Seeks update playback immediately. During rapid seeking, the browser saves about once a second and again at the last position. Background timers can run late. Unexpected shutdown can lose recent edits or the last jump, however far you moved. Older in-memory queues cannot be migrated.

**Clear queue** clears the saved list. **Forget Dropbox** also removes its local device key and snapshot. Revoking agent access does not erase your queue. A new authorization, browser storage loss or a different person cannot restore it. Conflicting tabs do not merge: if a save loses the revision check, reload that tab before editing again. Files, folders, servers and one-visit connections stay in memory only.

Open **Queue** in the music note to play a row or clear the queue. The player stops at the end. Skipping while paused or talking changes the selection without starting playback. With chat permission, ask for searches, filtering, album order, or queue edits. Each edit can add up to 100 tracks, up to 1,000 queued. Removing the current track stops playback.

Search uses names, file types, available tags and folder labels. Tag coverage varies. The local picker examines the first 64 KiB of up to 512 MP3 or FLAC files for common ID3v2 and FLAC tags. Dropbox uses file and folder labels without downloading the collection. Server libraries use available provider metadata.

## Named libraries

Use the matching Audio revision above. See [Libraries in Settings](LIBRARY-SETTINGS.md), [Serve a browser folder](LOCAL-LIBRARY.md) and [Connect Dropbox](LIBRARY-DROPBOX.md). No existing files, grants or browser sign-ins are converted. You can keep using the personal sources without opting in. The [personal Dropbox source](providers/cloud/README.md) reads the entire app folder. A [named Dropbox library](LIBRARY-DROPBOX.md) requires a private subfolder of your choice, such as `/Music`.

**Who can see what:** A signed-in library owner can grant access by exact Pi person ID. A grant covers the collection, not a room, model or speaker. People with access can see titles, library name, owner ID and source availability and can retain the audio they receive. A folder host can infer which files are being read. Playback stays on the listening page, never announced in chat. The usual Audio lock-screen metadata still applies. Current-cue transport by a fresh request is separate from giving a chat access: no lookup by title, queue inspection, agent skip or session publication from a named library. Sharing an individual recording in the ordinary jukebox does not grant library access.

**Transport and privacy:** Named sources send audio through your Pi in exact authorized ranges of at most 256 KiB. The server holds active catalogs and in-flight ranges in memory; there is no whole-track staging, recording-size cutoff or fallback to the legacy player. Sign-out, loss of connection, source removal and revocation can stop listening. Do not expect a revocation to recall data already delivered. Reopen after reconnecting. The server stores the library name, owner, grants and opaque source binding in `server/anulman.music-libraries.sqlite` under its private data directory. Backups may contain this information. The fixed Music connections Thing binds encrypted Dropbox credentials in Pi Secrets; neither that Thing nor chat membership grants access. Trust the Pi operator and installed plugins. Reverting or uninstalling code does not erase grants or remove a provider authorization. Disconnect via Settings before removal and revoke provider access separately. Never restore stale access lists over newer revocations.

**Costs:** Opening loads metadata in batches of 100 (at most 10,000 entries; see each connector for tighter limits). The Pi admits 256 libraries, 32 concurrent catalog holds, eight per listener and four concurrent range requests per catalog. A slow source or saturated service can require reopening. Compressed range playback depends on the matched Audio decoder and browser, not the extension. M4A with its index at the end can take several serial reads to check and again to start, particularly over Dropbox. MP3 seeks based on coarse variable-bitrate tables can be off by seconds or skip/repeat near the end. Prefer constant-bitrate MP3 or indexed AAC for precise seeks. Canonical PCM WAV and supported FLAC use the existing range path. Direct selected files are unchanged.

## Connect directly

- **Dropbox**: [Set up read-only authorization](providers/cloud/README.md). Create your own scoped app with a globally unique name and choose **App folder**, not **Full Dropbox**. Enter its public app key, never the app secret. Dropbox normally creates `Apps/<app name>` on approval. This personal source needs no subfolder. If Dropbox shows Full Dropbox access, cancel: that key would list the whole account. No key? Use **Choose files** instead.
- **Navidrome, Jellyfin or Plex**: [Prepare a personal server](providers/servers/README.md). The Pi operator first allows the server's exact HTTPS origin. Direct browser access requires CORS.

The plugin uses no Spotify APIs. Only choose recordings you have permission to play.

**Personal Dropbox read-ahead:** With a matching Audio driver, the current player starts without waiting for a reserve, then aims to keep at least 30 seconds of source bytes ahead at 1× and reuse recent history for rewinds. This may use mobile data earlier, including the rest of a short track, and up to 20 MiB of additional in-memory pages plus temporary reads. Pause stops filling; stop, permission loss and disposal release the window. A remote denial cannot recall previously delivered bytes before the page learns about it. Keep Pi connected: the reserve can bridge provider stalls after filling, not loss of session authority. Slow connections, cold seeks, rate changes, browser suspension and decoder limits can still cause interruptions. No new caching for named libraries, unversioned servers, recording shares or speech.

**Switching networks with direct Dropbox playback:** If a request for the current track gets no response headers or stops receiving bytes for four seconds, Music cancels that attempt and can request the same range and revision again. Byte progress resets the timer. Music retries at most twice, after 200 ms and 800 ms, without issuing another Play. If the first attempt times out, its replacement allows up to 150 seconds of inactivity so a long interruption can still recover with a final retry available. The last attempt uses four seconds again. These are inactivity limits, not a guarantee of uninterrupted playback. A suspended browser can delay timers.

A retry on cellular can repeat data, up to 512 KiB extra across two retries of a 256 KiB page. A slow but silent connection may time out. If playback fails, check connectivity and resume manually. This policy does not apply to named libraries, neighboring tracks, authorization or catalog requests.

## Remember Dropbox

In **Music → Dropbox**, enter the public App folder key and check **Remember Dropbox in this browser** before Continue. Even if you used the old version, authorize once with a new Dropbox code: older short-lived grants cannot be upgraded. Remember is off by default. It requests offline access with the same read-only scopes. On approval the connection is saved before listing files, so **Reconnect Dropbox** can retry after a network error without another code. **Refresh Dropbox** updates even a populated library, drops unavailable revisions from the queue and keeps remaining tracks in their selected order.

When you open Music or a composer on the same Pi login and browser after a reload or compatible plugin update, the remembered library restores. Nothing plays. Your saved queue returns cued, never playing. Remembering Dropbox alone never grants agent access. **Disconnect** ends this tab's session until reload. **Forget Dropbox** stops restoring and clears the saved connection. It does not revoke the provider grant: to revoke it, remove the app from Dropbox's connected apps as well.

One remembered browser per person. Use a trusted, private browser profile. Pi's person-only `MyPreferences` holds an AES-GCM encrypted record, not raw credentials. Only this browser profile holds the non-exportable Web Crypto key in IndexedDB. No access tokens, one-time codes or PKCE verifiers are saved. This protects against an isolated preference or device-key copy, not malicious same-origin code or someone using your signed-in browser. Clearing site data, switching browser profiles or origins, private browsing, or provider revocation can require authorization again. A Pi backup alone cannot restore the device key. Replacing the saved browser removes the previous record; a disconnected client can retain its active session until it reconnects or its Dropbox access expires.

## Listen together

Use the music note for playback. To import a private queue, open **Jukebox** in the session and expand **Import private queue**. When the session has tracks, use **Private queue** or **Session queue** to switch views while paused. All conversations in that session share one queue. **Replace session queue** or **Add to session queue** publishes the listed titles to everyone who can read it, not files, library access or private track IDs. Replacing a queue stops its listeners. Nothing starts just because you open or import a queue.

**Shared titles stay on the Pi server** until you remove the entries, choose **Clear session queue** or delete the session. People who join later can see them too. Server administrators with database access can read these titles, and backups may retain old copies. The server remembers the order, selected occurrence and position, not your private track mappings, files or credentials. Clearing your private queue does not clear the session queue.

After a server restart the session is paused. Pair your tracks if needed and tap **Play here**. The server saves progress about every five seconds while playing. An abrupt shutdown can lose that much progress. Rapid seeks update playback immediately, but the server saves about one target per second. A crash mid-seek can lose the last jump, however far you moved. To save the latest position, choose **Stop for everyone** before shutting down. If server storage fails, recent edits may not survive a restart. Check the queue after storage recovers and retry a failed Clear.

Choose a matching recording from your own library or use a [shared recording](#share-a-recording), then tap **Play here**. Imported entries are paired in the importing tab. Identical titles never count as a match. Other devices can watch the session clock without playing. **Pause here** leaves the session on this device only. A spoken Pause cannot reliably identify your device: use **Pause here**, not **Stop for everyone**. After leaving, use **Play here** to rejoin at the current position. This replaces personal playback without editing your private queue.

By default even viewers who cannot send chat messages can change tracks, seek, reorder the session queue or stop everyone. To restrict this in the current session, an administrator can ask the agent to limit viewers to listening and confirm **Approve: Limit viewers to listening** on the request card. To restore access, request **Approve: Allow viewers to manage music**. Only an administrator’s explicit confirmation changes the policy. No viewer needs chat access to listen.

Music plays at normal speed (1×), including queues saved at another speed. Volume and output remain local. **Stop for everyone** preserves the position and cancels automatic reconnects. When no one is listening, find it under **Session options**. **Reset** rewinds the selected track while stopped. Neither starts playback.

Drag the six dots beside a track to move it. To scroll, start on the row instead of the handle. With the handle focused, press Space or Enter, move with ↑/↓, Home or End, then press Space or Enter to drop. Escape cancels. If the queue changes during a move, start over.

Viewing a different session doesn’t move playback. For example, while listening to Alpha, open Bravo’s queue, choose **Pair to play** if needed, then tap **Play Bravo here**. Alpha keeps playing while Music checks your recording and asks Bravo to join. Use **Cancel switch** to stay on Alpha. If the checks fail or take longer than 15 seconds, Music cancels the switch. This does not affect other listeners.

Music reads a short prefix of a local file. A server may need to send a range or even the whole track (up to 64 MiB) before you hear anything, and may count the request as a play even if you cancel. Bravo can briefly show a buffering listener and disable **Reset** during admission.

There is only one player. If decoding or browser permission fails after Bravo takes over, Music won’t restart Alpha on its own. **Resume Alpha** rejoins at the current position if you still have access and the same recording is selected and still available. Otherwise, reopen Alpha to check the queue. During loading, the lock screen may show paused. Pause or Stop cancels startup if the OS delivers the action. Use **Pause here** in the panel if in doubt.

Revoke temporary access in **Settings → Music** on the tab where you granted it, or on the original chat card.

If all listeners disconnect, the clock freezes. After a brief interruption a previously playing tab may follow a new selection if access is still valid and that entry is already paired. Otherwise check your pairing and tap **Play here**. Reloading loses this tab's pairings. A shared queue is not a backup of your library.

### Share a recording

Only share a file you have permission to distribute. **The Pi host and everyone who can read the session while sharing is active can save the whole file**, including embedded tags and artwork. This includes new readers. Revocation stops future requests, not copies already delivered.

1. Choose an audio file in **Files on this device**. Select its entry in the session queue and check the local pairing. Direct connections to Dropbox and personal servers cannot publish recordings.
2. If you can manage the queue, tap **Share recording**. Check the filename and session, then tap **Share for 30 minutes**. The panel shows when access ends. This does not start playback.
3. Keep the sender tab open and connected. You can close the player panel. If the browser suspends the page, listeners may stall. A request for missing bytes can wait up to 15 seconds on the host. On a slow connection, pair an independent copy instead.
4. To end access early, tap **Stop sharing**. The sender or a session administrator can do this. **Pause here** and **Stop for everyone** control playback, not file access.

Access expires 30 minutes after approval, **even during playback**. The recording can be longer. Sharing does not renew automatically. Closing or disconnecting the sender, signing out, removing the entry, losing publishing permission, or restarting Pi can end sharing sooner. To continue, share again and ask listeners to tap **Play here**. The queue title stays until removed.

### Listen without a private library

Open the session and tap **Play here** for a shared entry. You need read access, not permission to send messages, a connected library or an agent grant. If you already paired your own recording, Music uses it first. It never guesses a match from the title. If the sender stops sharing, Music does not automatically substitute a different recording.

Sharing works with local audio files even if this browser cannot play them. Music currently streams FLAC and standard PCM WAV on browsers with compatible FLAC playback. WAV needs a 44-byte RIFF header and signed 16- or 24-bit mono or stereo samples at 8, 16, 22.05, 24, 32, 44.1 or 48 kHz. Extra chunks such as LIST, extensible or floating-point WAV and RF64 are not supported for streaming. Audio reads PCM at its original bitrate and prepares it locally for playback. For other formats, pair a playable local copy.

If a solo Voice call or a different output format blocks playback, pause locally and turn Voice off. Start the recording first, then start Voice again. Music never restarts the microphone.

### Transfer limits

There is no 64 MiB relay file limit or full upload step. Music requests bytes on demand over the existing authenticated Pi connection. A seek may request the same bytes again. Listening through a recording can transfer the whole file or more. The sender supplies missing pages; the host sends a copy to each reader. Music never places a reusable download link in the queue.

Pi keeps up to eight 256 KiB pages in memory per share, even for small files. It combines concurrent requests for the same missing page and can request four missing pages at once per share. The host allows one share per session and eight at once, for up to 16 MiB of cached recording data plus in-flight requests and playback buffers. At capacity it refuses new shares instead of evicting active ones. A busy reader can retry by tapping **Play here**.

## Ask the agent

### Control existing playback

Ask by text, prompt template or Voice to pause, pause to talk, or resume the selected private track. **Play** without a title and **Resume** use the exact selection, even a paused track restored after reload. No prior play, chat library grant or second tap is required by Music. Access to the recording is still required, and browser autoplay policy may require a manual Play. Reloading alone never starts music. If nothing is selected, these commands never pick the first track. The agent interprets your message and may misunderstand it. This is not speaker verification. Disconnect in Devices to disable these requests. The music note and system controls still work.

After upgrading or rolling back, reload open pages and use the matching worker. Older pages on an upgraded server still accept ordinary transport but cannot receive seeks. A newer page or worker cannot use the newer controls on an older server. No missed command is replayed.

Try **“Jump to 2:15”**, **“Skip forward a minute and a half”** or **“Go back 30 seconds”** by Voice or chat. These move within the same private track, without a chat library grant. Playing stays playing; paused stays paused. Relative moves use the position when the player receives the request. Rewinding past the start lands at zero. A request at or past the end is declined rather than advancing the queue. Music won't guess a duration or open media to seek. A restored paused selection can change its saved offset if the browser remembers a seekable duration for that exact recording revision. Older saves without this information must wait until Audio knows the duration. Neither the position nor track details go back to the agent.

Keep one chat composer open on the listening page. Voice can still control that page when you switch apps or lock the screen, provided the browser, Voice and the audio route stay active. A chat pane hidden inside Pi is not eligible. Returning to Pi does not repeat a command.

The page’s private player spans chats. A request requires a fresh signed-in message, Send access, the same Devices attachment and the unchanged player in that exact document. It expires after 15 seconds. Seeking, another message, a slow answer or a suspended browser can leave the command unconfirmed. Devices renews its connection every 20 seconds; a 75-second lapse expires it. If unsure, bring Pi to the foreground and check playback and Devices before asking again. A delivered command cannot be recalled by Stop and can take effect even if confirmation never arrives.

Next and previous also require library permission in that same chat on that same page. Search, queue edits and explicitly requesting a new track by title are separate operations on the library you granted, which can be on another page. Disconnecting Devices is not library revocation. For shared playback use the jukebox controls.

### Allow private library access

Named libraries are not eligible for chat access. On a single-person Pi, connect a personal source and return to a trusted chat. Ask for library access with this chat open in one tab. The agent can request an inline card with `music_access`. Only you can select **Allow library access**. Choose **Not now** to decline. Reply in chat to continue. Requesting or approving access does not start playback. Approval lets the main agent control playback, search and see limited metadata, and inspect and edit your queue. Names, tags, immediate folder labels, file names, counts and queue information may reach the model and stay in chat history. File contents and provider credentials are never returned by the tools. Old control-only permissions do not carry over.

For a new track or queue start, Music can try to open audio on the granted page while it’s in the foreground, even after your tap expires. This requires a current request from you in that chat. A search or queue edit can come first. After five minutes, or if another message intervenes, this extra permission to open audio expires. A prepared player still works as before. Your browser may refuse playback. Check the player and tap **Play** if needed.

By default this access lasts only for the current visit. With a remembered Dropbox library you can first check **Remember for this chat and Dropbox connection on this browser**. One saved chat per browser profile and person. Restore requires the same Pi, person, browser profile, session, conversation and Dropbox authorization. It does not issue searches, replay commands or start playback. A second person on the Pi disables agent access. Only one tab can control a conversation and only one conversation can control a tab at a time.

If the page briefly loses its connection to Pi, track reads stop. Music can continue on the same player after reconnecting and checking access. While Roam shows **Buffering**, the lock screen may still show Pause or an advancing clock because it has no buffering state. Check Roam for current status. **Pause** cancels automatic continuation. If playback stays paused, choose **Play**.

Remembered Dropbox playback needs the same uninterrupted library authorization, and an agent-started track also needs the same chat grant. Reconnecting never presses Play. On reconnect, Music rechecks remembered access before accepting new commands. A one-visit grant does not reconnect. If the player did not reply, the command may still have run. Check the current track and queue before asking again.

Open **Settings → Music** and select **Revoke library access** or **Revoke remembered library access**. Saved access can be revoked there even without a connected library. This ends library sharing, granted actions and grant-dependent playback. To disable same-page pause, talk, seek and resume as well, disconnect in Devices. It does not disconnect Dropbox or erase the queue. To stop playback and clear the queue, disconnect. Revoke cannot remove messages already sent. If revocation cannot be confirmed, close other tabs and check the connection to Pi.

For a new track, ask for the exact filename (including its extension) or the title followed by a format, such as **Kite Parade M4A**. Music never falls back to another format for these requests. Without a format, a title request prefers one playable lossless copy over lossy or unknown copies. This applies only to different formats with the same exact filename stem in the same selected folder or personal Dropbox directory, matching labels and track positions, and a track number or artist and album. Loose files without folder information, conflicting tags and ties still need clarification. This does not change search, explicit queues, resume or named libraries.

Music uses format labels and the current Audio route, not extra reads. FLAC is a lossless hint; an explicit codec takes precedence, including ALAC or PCM. M4A alone says nothing about the codec. Music does not compare masters, bit depth or sample rates. A larger file may take longer to start or use more data. Browser support cannot guarantee decoding. No other copy is tried if playback fails. A prepared Voice route can prevent switching between local and streamed files; stop Voice to release it.

Ask by text or voice for a uniquely named track, a filtered album in track order, or queue changes. An accepted playback command means the browser player agreed to act, not that sound reached your device. If the player refuses a command, check the music note on the listening device. No second microphone or transcript inspection. There is no cumulative search or queue allowance. Each response shows at most 20 tracks. Ask for specific music, not a library inventory. Music keeps temporary IDs for the 1,000 most recently shown tracks. Older IDs expire, as do all IDs on reconnect. An expired ID cannot target another track.

Existing valid saved permissions work even if the previous allowance ran out. If you still see `budget`, update Music on the server and reload the page. No need to grant access again. The local page slot stores a receipt and scope identifiers. Pi's plugin-owned SQLite ledger keeps only hashes, unused legacy counters and revocation status, never queries or library contents.

## Installation and verification

MIT plugin for Pi Roam 1.12.0. No runtime npm dependencies. Uses `preferenceSection`, `composerPart`, `toolCard`, `Http`, `RolePersons`, Chord remotes and the main worker's `HarnessPlugins` extension. Named libraries use `pi.secrets` and `pi.sign-in`. Existing-playback requests additionally need the generic submission API. Tested on Node 26.15.1. No host files are patched.

Installing a plugin grants it access to your Pi. Adding a source in **Plugins → Add plugin** affects the whole Pi, not just one workspace. Wait until calls are idle: applying web changes remounts every open page. Reload after installation to get the new content policy. Audio permits `blob:` media. Music permits connections to the Dropbox API and content hosts. It does not allow third-party scripts. With personal sources, selecting files does not upload them. Only an explicit recording share relays them through Pi; personal provider credentials stay in the browser. Named libraries instead relay requested ranges through Pi, persist configuration and grants, and keep Dropbox authorization in the server vault. Listeners never receive provider credentials. Dropbox receives its own authorization requests. Other trusted same-origin plugins share the page's privileges. Provider requests go to the selected provider. Don't enter credentials in chat. The player does not persist the named track catalog or audio. Shared tool results are subject to conversation retention.

Disconnect named libraries separately before rollback. To remove the saved personal preference, revoke remembered music access and select Forget Dropbox first. Otherwise the encrypted record can be used again by a compatible release. To roll back, disconnect in Music, revoke provider access if needed, then remove the source from Plugins and reload. No database migration is needed.

For a development checkout run `npm install --ignore-scripts`, `npm run check`, `npm test`, `npm run test:tear` (Bun on PATH) and `npm run test:page` with Node 26.15.1 or newer. For the browser test, set `CHROMIUM_BIN` if Chromium isn't on the default path and optionally `MUSIC_SHOTS` to a private screenshot folder. Tests use synthetic fixtures, a scripted model, isolated Roam servers and simulated audio events. They don't certify live accounts, Vivaldi or physical iPhone audio routing.

## Optional diagnostics

For optional chat diagnostics this adapter checks the **legacy** [PlugDebug](https://github.com/anulman/pi-roam-plug-debug) URL and commit below. Neither the renamed repository nor npm matches. The legacy collector also requires Git contributors; do not expect events from npm builds. Do not install both. Check the installed revision and source before relying on the integration:

`https://github.com/anulman/pi-roam-plugdebug@49a9924f6a4e414c17d8ce65f199993329347e64`

Collection is off by default. Ask the assistant to turn on debug mode, reproduce the issue, then ask it to read the events. The local buffer rolls over after three minutes. Events read into chat may remain in the conversation after collection stops.

Music works without PlugDebug. When PlugDebug is absent, Pi Roam reports the optional `anulman.debug.catalog` contribution as `registry_undeclared` on the server and ignores it. This does not prevent music commands or grant access to the library.

For authorized Dropbox playback, `music.range.current-*`, `prefetch-*` and `warm-*` distinguish direct active-track reads, same-track decoded lookahead and adjacent head warming. `request` is an authorized fetch attempt, `response` a successful HTTP response, `body` entry into body consumption after header checks, and `validated` the complete, exact range. `abort` and `failed` are distinct. These first-occurrence codes repeat at most once per three minutes. `music.more.validated` reports repeated non-warm completions at most once per 30 seconds. No metadata scans, range values, filenames, headers or credentials are included. Read promptly: PlugDebug returns the most recent 96 events and may omit earlier markers.
