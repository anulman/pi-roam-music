# Connect your own Dropbox folder

For the shortest path, open **Music** in Roam’s preferences and select **Choose files**. Use a Dropbox folder synced to this computer. On iPhone, install and sign in to the Dropbox app. In Files, open **Browse → … → Edit** and enable Dropbox. Then use **Choose files** in Roam. Download the files to your device first if the picker cannot open them. This route requires no app registration. The same picker can open local copies from Google Drive, OneDrive, or Nextcloud. These are not direct connections to those services. Folder selection depends on the browser and the file provider. [Apple’s guide to third-party storage in Files](https://support.apple.com/en-us/102238).

## Connect the dedicated Dropbox app folder

Use only music you own or have permission to play. You need your own [Dropbox scoped app](https://www.dropbox.com/developers/apps/create) and a secure browser context. This path uses the [Dropbox OAuth code flow](https://developers.dropbox.com/oauth-guide) with PKCE. It does not need a redirect URI, client secret, generated access token, or code in chat.

1. In the App Console, select **Scoped access**. Choose **App folder** only. Do not reuse a Full Dropbox key. Dropbox creates the folder on authorization. No subfolder is required.
2. Under **Permissions**, select `files.metadata.read` and `files.content.read`. Save the changes. The provider requests no write permissions.
3. Copy the public **App key**, not the app secret. In Roam, select **Dropbox** under **Connect a library**. Enter only the app key. Do not enter a shared link.
4. On a trusted private device, check **Remember Dropbox in this browser** for optional offline renewal. This saves the public key first and the connection after authorization. Select **Continue** and then **Authorize on Dropbox**. Confirm that Dropbox limits access to the app folder. The token scopes do not distinguish App folder from Full Dropbox. Cancel if broader access is shown: the app lists the entire authorized root. Bring the one-time code back to the same tab. Enter it in the masked field and select **Confirm App folder and connect**. If the browser closed that tab, start again.
5. If the folder is empty, add files to the app folder in Dropbox and tap **Refresh** in Music. Select a track to load it. Tap **Play** if the browser requires another gesture. To switch accounts, select **Disconnect**. To revoke the app’s authorization, remove it in Dropbox’s connected apps settings.

## Limits and checks

The browser lists up to 5,000 entries across 50 pages including subfolders. Pick a smaller folder if the listing exceeds either limit. It skips unsupported names, empty files, and files larger than 64 MiB. Track titles come from filenames. A selection loads a single revision as a Blob before playback. Refresh relists the authorized root. For an unsaved connection, reauthorize when the short-lived token expires. Saved connections renew automatically; a revoked grant needs a new code. If the page reloads during authorization, restart Continue for a new code: verifier and code never persist. A new remembered connection replaces the previous one for your Pi login. See [Remember Dropbox](../../README.md#remember-dropbox) for storage, recovery and forgetting. Dropbox limits how many people can use an app in development mode.

The synthetic test uses `node --test providers/cloud/dropbox.test.ts` from the plugin directory. It replaces network calls and uses no account or music. A separate Chromium test exercised the React setup and connection handoff with intercepted requests. Real Dropbox approval, CORS, playback, and the iPhone picker still need a user-authorized test.
