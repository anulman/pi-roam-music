# Use a named Music library

**Nothing is migrated automatically.** The personal source picker, saved browser connections and existing chat grants stay separate. To continue as before, leave **Libraries** alone. To use the same collection on your other signed-in devices, create a new library. Its name, owner and access list live on this Pi. Playback, queues and the open source are still specific to your player.

## Create and share

1. In **Settings → Music → Libraries**, choose **Add library** and give it a short, distinct name. Don't use a private path as a name. Choose [Folder on this device](LOCAL-LIBRARY.md) or [Dropbox app folder](LIBRARY-DROPBOX.md) and follow the confirmation steps. Check the tracks yourself before sharing. A new library starts private.
2. Ask the recipient to copy **Your Pi person ID** from their own Music settings on this Pi. Verify it with them directly. There is no account directory or automatic access for chat participants. Open **Manage access**, paste the ID into **Share with**, check the displayed ID and library name, then press **Share library**. Only the owner can manage access. The limits are 16 libraries per owner and 64 grants per library.
3. The recipient opens Music settings under that Pi account. No Dropbox login, local folder or per-chat grant is needed. Access covers every recording available through this library, including future additions to the connected Dropbox folder. Give it only to people entitled to receive those recordings. Anyone who receives the bytes can retain them.

**Removing a role is not revocation.** Both owner and recipient need a current role somewhere on this Pi, not necessarily in the same chat or workspace. Losing the last role suspends access. The same person ID can regain access when assigned another role. Use **Revoke** or **Disconnect library** before removing roles or uninstalling Music. Account removal is separate; automatic cleanup may not run if the plugin is absent.

Sharing an individual recording in a session jukebox does **not** grant library access. Opening a named library does not announce its titles in the session or authorize the agent to browse it. Use the personal source flow for existing chat controls or jukebox features.

## Listen or change access

- **Open library** loads the catalog. If another source is open, first close it in the player or disconnect that personal source. Search by title or available artist and album metadata in settings or the full player. Source files may supply only a title. Results appear 20 at a time. **Play** replaces your private queue; **Queue** appends. Audio output and format support are required. **Close in player** releases this player's selection, not the library or its permissions.
- **Revoke** next to an exact ID removes that account's access, not other listeners'. Pending or future requests can stop; already delivered data cannot be taken back. **Disconnect library → Disconnect for everyone** removes the library and all grants, not the original files. Provider-side authorization is separate. Adding the source again creates a new private library.
- A device folder needs its serving tab online. As owner, use **Manage access** to review grants before reconnecting. Dropbox's **Configured** means a binding exists, not that the folder is reachable.

## Local component check

The UI uses the existing Music preference section and full session panel on the MIT Music base `0f25caf561e5d36da8f60f22c5d84a7f4dc767f2`. With Node 26 and the Roam source workspace's React, esbuild and jsdom dependencies available, run `node --test test/library-panel.mjs`. This isolated test exercises real rendered controls against synthetic sources and a fake directory. It does not test the host, provider credentials or streaming; run the integrated browser checks separately.
