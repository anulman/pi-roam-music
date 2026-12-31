# Changes

## [0.18.1]

Offer a rolling private Dropbox buffer to Audio 0.10.1 and support both matched Git adapter pairs. Older npm Audio retains its existing playback path with the prior Git Voice.

## Earlier changes

Ask Voice or chat to jump to a timestamp or move forward or back within the selected private track. No library grant needed. A seek never starts playback or changes tracks.

Use the music note for playback and output selection. Import private queues from the full **Jukebox** panel. Manage sources and revoke library access in **Settings → Music**. The original chat card still supports revocation.

**Privacy change:** Lock screen controls and track details, speech ducking and Voice output preparation are automatic where supported, even if previously set to Off. Track details may be visible on locked devices and connected displays. This does not grant chat access or start a queue.

Music no longer cuts off an authorized chat after 24 requests or 100 tracks. Existing saved permissions still work unless revoked. Individual search and queue limits are unchanged.

## [0.18.0]

Play selected files and personal server tracks through Audio in the main window. Dropbox streaming now requires FLAC and browser support for MediaSource or ManagedMediaSource. Audio can preload the first page of each neighboring track. Use Audio’s speaker choices during shared playback where supported.

## [0.17.0]

Open **Audio output** from the music note to check speakers or request a direct playback destination. A Play button in chat can start the authorized queue with a tap.

## [0.16.0]

Music now provides a queue and bounded byte ranges to Pi Roam Audio. Use Play with or without Voice. With the matching Voice build, start Voice before playback to enable speech ducking. Local and Dropbox files no longer have a whole-file size limit. Without Audio, manual playback is limited to files you selected locally.

## [0.15.0]

Try native browser playback for Dropbox and local FLAC on the shared Voice output. Start Voice prepares one seekable element for playback, speech ducking and track changes. Music registers system controls in the player frame. Browser and lock-screen support varies. Resume can now start a restored selection at its saved position after an authorized request.

## [0.14.0]

On a running shared output, continue to the next supported FLAC after a track finishes in the background. Support delivered lock-screen navigation, scrubbing, and Play after a lock-screen Pause. Voice Next and Previous can switch to a queued FLAC without stopping the current track before the replacement is ready. System controls vary by browser and audio route.

## [0.13.1]

Keep the system playback clock in sync even when the queue is not saved. Use a safe filename if Music cannot publish the title. Mute the paused preparation element until Music needs it for browser playback. The operating system still decides whether to show a lock-screen card.

## [0.13.0]

Stream large FLAC files from Dropbox and local files on prepared Voice output. An explicit request can start while Pi is in the background. Music keeps speech ducking on the same output without waiting for the whole track. Pause, seek and cancellation stop outstanding reads.

## [0.12.0]

A new Play or queue Start request can use the running output prepared by Start Voice while Pi is in the background. For tracks that need browser playback, Music can reuse the same player and running speech gain. A hidden track change no longer stops a song on the attached route to cue another.

## [0.11.0]

Start Voice can prepare playback directly with the matching Audio and Voice commits. No second setup step. A saved Off stays Off. Library, queue and chat permissions are unchanged.

## [0.10.0]

Share playback through an independently verified Audio installation with explicit provider and client approval. Keep manual playback available without Audio. The preference, library, queue and chat grant formats are unchanged.

## [0.9.1] — foreground cue retry

- A new foreground play request can start a track cued in the background without reloading it. Returning alone never starts the cue. A real playback denial still needs a tap. No change to hidden playback admission or automatic succession.

## [0.9.0] — shared mixer

- Use mixer gain for startup and speech changes on compatible shared tracks. Preserve legacy quiet control when unavailable. No change to privacy preferences, composer, browser fallback, transport or playback permission.

## [0.8.1]

The Music note sits to the left of Voice on paired installs. Lock screen controls, speech ducking and shared preparation default on where supported. Existing Off choices stay off. Voice playback adjustments are grouped in Music settings. Library connections and agent access still require permission. A background media Pause is identified on return. Paired Pi Audio releases can retain a briefly interrupted shared track while the system restores active duplex output.

## [0.8.0]

Now Playing shows track tags, elapsed time, duration and a seek control. Tap the note beside the microphone for a floating player and queue. Chat permissions live in Settings → Music. Lock screen metadata and controls are optional and off by default.

## [0.7.2]

Use optional Pi Audio as the only coordinator for shared output. Missing plugins leave ordinary Music usable. Stored preparation and ducking choices are independent. No change to grants, library or queue storage.

## [0.7.1] — unreleased experiment

Restore opt-in Voice playback and same-element browser preparation for the private paired build. Keep native Voice Activity ducking, saved queue and permissions. No tracks play on preparation.

## [0.7.0]

Use Voice’s native activity registry for ducking. Music plays independently, without a shared decoder, gesture hook, silent preparation or custom page events. Keep saved queue, preferences and consent. If the browser blocks playback, tap Play on the selected track.

## [0.6.4]

Respect possible native pauses during Voice’s optional duplex trial. Do not automatically wake a suspended browser audio graph when duplex was observed during the switch. Music does not change audio session policy.

## [0.6.3]

Hold existing shared and browser output across brief app switches. Limit wake attempts to an observed return, report the actual route, preserve the held cue and never automatically press Play. Protect paused, interrupted and expired routes from stale track-end events.

## [0.6.2]

Keep the opted-in Voice handoff during same-person Dropbox restoration. A trusted Voice start also prepares a browser player with at most 125 ms of local silence, paused as soon as playback begins. Reuse it on an authorized foreground request when shared decoding is unsuitable. Distinguish size, format, browser denial and interruption locally.

## [0.6.1]

Allow a short-lived owner request to enable shared output once for the specified person on their remembered Dropbox browser. No default change or automatic Voice or playback start.

## [0.6.0]

Remember encrypted Dropbox queues in the same browser, including duplicates and a best-effort paused playhead. Never autoplay after restore. Add opt-in shared Voice output for bounded FLAC and PCM WAV playback with explicit browser fallback.

## [0.5.3]

Wait briefly for system audio on an interrupted graph behind still-playing media. Distinguish browser pauses, suspended output, playback denial and interrupted output. Stop waiting on pause, timeout, position drift or track end; never force playback or advance on an interrupted end.

## [0.5.2]

Cold background starts cue the requested track without opening a music graph or starting playback. Return to the same tab and tap Play. Reuse a previously playing element for safe same-library queue replacements. Report needsTap on blocked cues; no automatic retries.

## [0.5.1]

Remember the speech ducking switch per person and browser, show saved versus active state and distinguish browser playback denial from audio route interruption. Support one-time, person-scoped setup on explicit request.

## [0.5.0]

One explicit grant for playback, search, metadata and queue editing. Optional browser restore for one chat and remembered Dropbox connection with durable limits and revocation. Natural queue advances reuse the audio element and prefetch one selected successor. App switches can wake suspended Web Audio without replaying media. Blocked starts and stalled loads now show Play or Retry.

## [0.4.0]

Optional speech ducking for a compatible Pi Speech Activity v1 publisher. Music reduces its gain rather than sending transport commands. Settings checks support and explains how to switch when needed. Explicit Talk during loading still cancels the pending start.

## [0.3.0]

Optional encrypted Dropbox restore with read-only offline refresh, retry, disconnect and forget. Refresh a populated library without losing surviving queue entries. Browser pauses now invalidate delayed starts. No automatic playback, pairing or metadata consent.

## [0.2.0]

Search and refine the connected library, inspect matches, and build a queue in any order. Selecting one track now plays only that track. Manual pauses and Talk survive queue navigation. Search and queue tools require a second, revocable opt-in to share limited metadata.

## [0.1.1]

Dropbox now opens the app folder without a path. An empty library can refresh after you add audio. Do not use a Full Dropbox app key.

## [0.1.0]

Local and remote library setup, in-tab playback and composer controls.
