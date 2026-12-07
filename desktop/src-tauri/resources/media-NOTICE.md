# Bundled media components

- The Sonatario 3.3.0 Beta 4 distribution uses FFmpeg and FFprobe 8.0,
  built from upstream FFmpeg and LAME 3.100 under LGPL-2.1-or-later.
  The corresponding sources, license texts and build script are provided in
  `Sonatario-3.3.0-beta.4-ffmpeg-source.tar.gz` alongside the macOS archive.

- Douyin favorites use the unmodified douyin-open-cli 1.0.12 executable
  from the Douyin Open Platform. The build verifies the official archive
  and executable checksums. Users authorize their own accounts in the app.
  [Official distribution](https://open.douyin.com/api/douyin/v1/cli/version/)
  [Douyin CLI usage terms](https://lf3-cdn-tos.draftstatic.com/obj/ies-hotsoon-draft/microapp/86028a46-aa98-44d8-96eb-7b6add11cbe9.html)

- yt-dlp 2026.10.26 is distributed as an unmodified upstream macOS
  executable. The upstream code is available under the Unlicense. The
  standalone executable includes third-party code and is licensed under
  GPL-3.0-or-later. The accompanying license files contain third-party
  notices and source locations.
  [Release](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26)
  [Source and build instructions](https://github.com/yt-dlp/yt-dlp/tree/2026.10.26)
  The upstream executable retains its signature so its PyInstaller launcher
  can extract and load its own Python runtime.
