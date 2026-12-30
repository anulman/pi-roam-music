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

The player reads up to 10,000 tracks. A metadata response can be up to 4 MiB. There is no transcoding, library editing or server discovery.

## Streaming FLAC

A browser with FLAC MediaSource or ManagedMediaSource support can start compatible tracks after reading only the first pages, even above 64 MiB. Common 16- or 24-bit mono and stereo FLAC at 44.1 or 48 kHz work with the streaming decoder. High sample rates (88.2 kHz and above), surround sound and some block sizes need native playback. Other formats also use native playback. A whole file must fit within 64 MiB and use a codec your browser supports.

Allow the `Range` request header on your server and any proxy. Return `206 Partial Content` with exactly the requested original bytes, no compression, an exact `Content-Range` with total size, and a stable strong `ETag`. Expose the headers to the browser with `Access-Control-Expose-Headers: Content-Range, ETag, Content-Encoding`. A changed revision, incorrect range or denied read stops playback rather than mixing files.

Jellyfin and Plex use authenticated GETs. Navidrome uses a form POST to keep your key out of URLs, so some servers ignore its range requests. If the server sends the whole file, Music applies the whole-file limit. If a partial response lacks a visible validator or the decoder cannot use the track, Music may request the whole file separately. Your server may count multiple requests per play. Music skips whole downloads for known oversized files.

On Safari, Voice and music can share either a native or a streaming output but cannot always switch between them while Voice is active. With mixed libraries, start large FLAC tracks before Voice. If a switch is blocked, stop Voice and select the track in the queue. Music checks known limits before changing tracks. An unknown format, size or server failure may only surface after playback switches.

## Verification

Run `node --test providers/servers/library.test.ts` from the plugin root. The tests substitute synthetic metadata and nonmusic bytes for all network responses. They cover authenticated requests, pagination, isolation, error handling, disconnect, cancellation, and size limits. A Chromium mobile viewport check used the real React settings components with synthetic server routes. No personal library, hardware, account, live server, mobile codec or production CORS configuration was tested.
