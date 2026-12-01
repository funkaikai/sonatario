# Bundled media components

- The Sonatario 3.2.2 Beta 1 distribution uses FFmpeg and FFprobe 8.0,
  built from upstream FFmpeg and LAME 3.100 under LGPL-2.1-or-later.
  The corresponding sources, license texts and build script are provided in
  `Sonatario-3.2.2-beta.1-ffmpeg-source.tar.gz` alongside the macOS archive.

- yt-dlp 2026.10.26 is distributed as an unmodified upstream macOS
  executable. The upstream code is available under the Unlicense. The
  standalone executable includes third-party code and is licensed under
  GPL-3.0-or-later. The accompanying license files contain third-party
  notices and source locations.
  [Release](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.10.26)
  [Source and build instructions](https://github.com/yt-dlp/yt-dlp/tree/2026.10.26)
  The upstream executable retains its signature so its PyInstaller launcher
  can extract and load its own Python runtime.
