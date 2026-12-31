# Connect your own Dropbox folder

For the shortest path, open **Music** in Roam’s preferences and select **Files on this device → Choose files**. Use a Dropbox folder synced to this computer. On iPhone, install and sign in to the Dropbox app. In Files, open **Browse → … → Edit** and enable Dropbox. Then use **Choose files** in Roam. Download the files to your device first if the picker cannot open them. This route requires no app registration. The same picker can open local copies from Google Drive, OneDrive, or Nextcloud. These are not direct connections to those services. Folder selection depends on the browser and the file provider. [Apple’s guide to third-party storage in Files](https://support.apple.com/en-us/102238).

## Create your own Dropbox app

Use only recordings you have permission to play. Both direct connections use a secure browser and the [Dropbox OAuth code flow](https://developers.dropbox.com/oauth-guide) with PKCE. No redirect URI, client secret or generated access token is needed.

1. In the [Dropbox App Console](https://www.dropbox.com/developers/apps/create), choose **Scoped access → App folder**, **not Full Dropbox**. Use a dedicated app, not a key that can read your whole account.
2. Choose a **globally unique app name** that Dropbox accepts. It doesn't have to be `Music`. Dropbox normally creates `Apps/<app name>` on first authorization. Use the folder Dropbox creates, not a look-alike folder you create yourself.
3. In **Permissions**, enable `files.metadata.read` and `files.content.read` and save. Music needs no write permissions. Copy the public **App key** from **Settings**. Never paste the app secret, an access token or a shared link into Music. Keep authorization codes out of chat.

**Which folder?** The [named library](../../LIBRARY-DROPBOX.md) uses a private subfolder you choose inside the app folder. The personal source below reads the **entire app folder**, including subfolders. The OAuth scopes alone cannot distinguish App folder from Full Dropbox. Check the grant on Dropbox and cancel if it is broader than App folder.

## Connect the dedicated Dropbox app folder

1. In **Settings → Music → Music source**, select **Dropbox** and enter the public **App key**. On a trusted private device, optionally select **Remember Dropbox in this browser** for offline renewal.
2. Select **Continue → Authorize on Dropbox**. Check for App folder access only. Return the one-time code to the masked field in the same tab and select **Confirm App folder and connect**. If you closed the tab, start again.
3. Put your audio directly in `Apps/<app name>` or anywhere below it. **No subfolder or path entry is required.** You can connect while the folder is empty. After adding files, select **Refresh Dropbox**. Open the music note in chat for playback.
4. To switch accounts, disconnect and authorize again. If you saved the old account, use **Forget Dropbox** to stop restoring it. Revoke the app separately in Dropbox’s connected apps settings.

## Limits and checks

The browser lists up to 5,000 supported tracks across 50 pages. Folders, empty files and unsupported names do not count against the track limit. Track titles come from filenames. Playback through Audio reads byte ranges from a selected file revision. Refresh relists the authorized root. For an unsaved connection, reauthorize when the short-lived token expires. Saved connections renew automatically; a revoked grant needs a new code. If the page reloads during authorization, restart Continue for a new code: verifier and code never persist. A new remembered connection replaces the previous one for your Pi login. See [Remember Dropbox](../../README.md#remember-dropbox) for storage, recovery and forgetting. Dropbox limits how many people can use an app in development mode.

`node --test providers/cloud/dropbox.test.ts` uses synthetic responses, including an empty app folder and a refresh. This checks the personal connector, not live Dropbox approval, browser networking, the iPhone picker or cross-device library playback.
