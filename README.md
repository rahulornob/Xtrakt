<img src="docs/logo.svg" width="72" alt="">

# Xtrakt

A Chrome extension for macOS that finds the videos and images on a page, lets you preview them, and downloads them.

![Xtrakt showing a video and its available qualities](docs/videos.png)

## Features

- **Videos:** lists what is on the page, with a preview player, quality choices and file sizes. Can save the sound only.
- **Images:** a grid filtered by size. Download the ones you pick, or all of them. "Find originals" looks for full-size versions on supported gallery sites.
- **Warp speed:** picks the fastest download method for each site.
- **Downloads:** live speed graph, progress, cancel and retry.

## Install

You need a Mac and Google Chrome 120 or later. Nothing else has to be installed first.

1. Paste this into Terminal and press Enter:
   ```
   curl -fsSL https://raw.githubusercontent.com/rahulornob/Xtrakt/main/get.sh | bash
   ```
   It downloads Xtrakt and the tools it uses (about 100 MB), checks each tool against a fixed checksum, and opens Chrome's extensions page.
2. In `chrome://extensions`, turn on **Developer mode** and click **Load unpacked**.
3. Press **Cmd + Shift + G**, paste (the path is already copied), press Enter and click **Select**.

Chrome does not let a script add an extension by itself, which is why steps 2 and 3 are yours. You only do them once.

**To update,** run the same line again, then click the reload icon on Xtrakt in `chrome://extensions`.

<details>
<summary>Install from a downloaded copy instead</summary>

Keep the folder somewhere permanent, run `./install.sh` inside it, then choose that folder in **Load unpacked**.
</details>

Files are saved in `Downloads/Xtrakt`.

## Limits

- Copy-protected (DRM) services such as Netflix, Prime Video and Spotify are not supported, and will not be.
- Made for video and images. Music and podcast sites are not a focus.
- Long playlists are listed up to 60 items at a time.
- Sizes above 1080p often need VLC or Chrome to play, not QuickTime.
- macOS only for now.

## If a site stops working

Open the Downloads tab and click **Update engine**. Sites change often, and this fetches the latest yt-dlp and gallery-dl.

## Privacy

Xtrakt has no server, account, analytics or ads. See [PRIVACY.md](PRIVACY.md).

## How it works

| Part | Job |
| --- | --- |
| `manifest.json`, `background.js`, `scan.js`, `popup.*` | Reads the page, watches for video streams, shows the interface |
| `helper/host.py` | Runs on your Mac while in use and does the downloading |

After editing `helper/host.py`, run `./install.sh` again. To remove Xtrakt and all its tools, run `bash ~/Library/Application\ Support/Xtrakt/extension/uninstall.sh`, or `./uninstall.sh` in a downloaded copy.

If you already have [aria2](https://aria2.github.io) installed, Warp speed uses it for direct file downloads. It is optional.

## Use it responsibly

Download only what you own, what is openly licensed, or what you have permission to save. You are responsible for following copyright law and each site's terms.

## Credits

Built on [yt-dlp](https://github.com/yt-dlp/yt-dlp), [gallery-dl](https://github.com/mikf/gallery-dl), [Deno](https://deno.com), [uv](https://github.com/astral-sh/uv) and [FFmpeg](https://ffmpeg.org) (builds from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static)). The installer downloads them from their own sources, under their own licences. Numerals are set in [Departure Mono](https://departuremono.com) (SIL Open Font License, see `fonts/LICENSE.txt`). Screenshots show Big Buck Bunny, © Blender Foundation, CC BY 3.0.

Xtrakt is released under the [MIT License](LICENSE).
