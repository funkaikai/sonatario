# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Stage and verify the pinned yt-dlp executable and notices for macOS."""

import argparse
import hashlib
import os
from pathlib import Path
import tempfile
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parent.parent / "desktop/src-tauri"
YTDLP_VERSION = "2026.10.26"
YTDLP_TAG = f"https://raw.githubusercontent.com/yt-dlp/yt-dlp/{YTDLP_VERSION}"


def stage(destination: Path, url: str, digest: str, size: int, mode: int, source: Path | None) -> None:
    def matches(path: Path) -> bool:
        if not path.is_file() or path.stat().st_size != size:
            return False
        with path.open("rb") as content:
            return hashlib.file_digest(content, "sha256").hexdigest() == digest

    if matches(destination):
        destination.chmod(mode)
        return

    destination.parent.mkdir(parents=True, exist_ok=True)
    print(f"Preparing {destination.name}", flush=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".media-") as temporary:
        staged = Path(temporary) / destination.name
        content = source.open("rb") if source else urlopen(Request(url, headers={"User-Agent": "Sonatario-build/1"}), timeout=60)
        with content, staged.open("wb") as output:
            remaining = size
            while remaining and (block := content.read(min(remaining, 1024 * 1024))):
                output.write(block)
                remaining -= len(block)
            if remaining or content.read(1):
                raise ValueError(f"{destination.name} does not have the pinned size")
        if not matches(staged):
            raise ValueError(f"{destination.name} does not match the pinned SHA-256")
        staged.chmod(mode)
        os.replace(staged, destination)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--yt-dlp", type=Path, help="Use an existing copy of the pinned binary")
    args = parser.parse_args()

    stage(
        ROOT / "binaries/yt-dlp_macos",
        f"https://github.com/yt-dlp/yt-dlp/releases/download/{YTDLP_VERSION}/yt-dlp_macos",
        "0f922c15ccc0b83eefa1c8bc9104e434318c4bf16e408e1ee93b7745a6efe0aa",
        37466304,
        0o755,
        args.yt_dlp,
    )
    licenses = ROOT / "resources/media-licenses"
    for filename, digest, size in (
        ("LICENSE", "7e12e5df4bae12cb21581ba157ced20e1986a0508dd10d0e8a4ab9a4cf94e85c", 1211),
        ("THIRD_PARTY_LICENSES.txt", "472aefe951c7db35e1657c1d13fd337140511ed6f2b329205105ad441c5a02b7", 243550),
    ):
        stage(licenses / f"yt-dlp-{filename}", f"{YTDLP_TAG}/{filename}", digest, size, 0o644, None)


if __name__ == "__main__":
    main()
