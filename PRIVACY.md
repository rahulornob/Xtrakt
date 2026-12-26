# Privacy

Xtrakt does not collect, sell or send your data to its authors. There is no server, account or analytics.

**What it reads:** when you open Xtrakt, it reads the current page to list its videos, audio and images. In the background, it notes the addresses of video and audio that your tabs load. These are held in memory for the browser session.

**What it connects to:** the site you are on, the servers hosting its media, and, when you install or click Update engine, GitHub and the Python package index (PyPI). Thumbnails for linked YouTube videos load from YouTube.

**Cookies:** requests are first made signed out. If a site refuses, Xtrakt tries again with your Chrome cookies for that address. They are passed to the helper on your Mac, sent only as part of requests for that media, and kept in a private temporary file that is deleted when the helper closes. If the helper is force-closed, leftovers are cleared the next time it starts, once they are two days old.

**Why each permission is needed**

| Permission | Reason |
| --- | --- |
| Access to all sites, `scripting`, `activeTab` | Find media on whichever page you open Xtrakt on |
| `webRequest` | Notice video and audio as they load |
| `declarativeNetRequestWithHostAccess` | Make previews work on sites that check where a request comes from |
| `cookies` | Retry with your sign-in when a site refuses |
| `nativeMessaging` | Talk to the helper that saves files |
| `storage` | Remember your settings and download list |
