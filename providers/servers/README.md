# Connect a personal music server

Before installation, set `servers` in the standalone plugin source `origins.ts` to exact trusted origins, for example `['https://music.example.org']`. No trailing slash, path or credentials. Origin names are visible in the page policy to all Pi users. Keep this list empty unless needed. Reapply a changed plugin and reload the page after the active voice session ends. Only these origins can receive server credentials.

In **Settings > Music**, choose a provider. Enter the HTTPS base URL of a server you trust, including its path prefix if applicable. Use `https://music.example.org` or `https://example.org/music`, not a web player or API endpoint. Never enter a password, admin key or credential in the URL. Use an account limited to your own authorized library.

| Provider | Credential | Requirements |
| --- | --- | --- |
| Navidrome / OpenSubsonic | A revocable player API key from your account | [API keys](https://opensubsonic.netlify.app/docs/extensions/apikeyauth/), [form POST](https://opensubsonic.netlify.app/docs/extensions/formpost/) and [empty-query search3](https://opensubsonic.netlify.app/docs/endpoints/search3/). Older password-only servers aren't supported. |
| Jellyfin | Personal access token from your user account | [Jellyfin API](https://api.jellyfin.org/). The token must identify a user through `Users/Me` who can list audio items and stream their original files. |
| Plex Media Server | [Personal Plex token](https://support.plex.tv/articles/204059436-finding-an-authentication-token-x-plex-token/) | Your own trusted server, reachable directly over HTTPS. Your token can grant broad account access. The server must expose JSON music sections and single-part original files. |

Choose **Connect**. The player loads titles and artists. It requests a file only when you play it. **Disconnect** cancels outstanding requests and clears the in-memory connection. This does not revoke your server token. Reloading requires you to connect again.

## Browser access

The browser connects directly to the URL you enter. The browser needs to trust the certificate. The server must allow the exact origin of your Roam page in its cross-origin settings. Navidrome receives form POSTs. Jellyfin needs `GET`, `OPTIONS` and `Authorization`. Plex needs `GET`, `OPTIONS`, `X-Plex-Token` and `X-Plex-Client-Identifier`. Redirects, browser cookies and HTTP URLs are not supported. Do not disable browser protections. Treat server and proxy logs as sensitive.

The player reads up to 10,000 tracks. A metadata response can be up to 4 MiB. Each original audio file must be at most 64 MiB and use a codec your browser supports. The browser buffers each selected file before playback. There is no transcoding, library editing or server discovery.

## Verification

Run `node --test providers/servers/library.test.ts` from the plugin root. The tests substitute synthetic metadata and nonmusic bytes for all network responses. They cover authenticated requests, pagination, isolation, error handling, disconnect, cancellation, and size limits. A Chromium mobile viewport check used the real React settings components with synthetic server routes. No personal library, hardware, account, live server, mobile codec or production CORS configuration was tested.
