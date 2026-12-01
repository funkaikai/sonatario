# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///
"""Build the Apple Silicon release FFmpeg from the matching source archives."""

import argparse
import hashlib
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile


# FFmpeg's upstream n8.0 tag and Debian's unmodified LAME 3.100 source tarball.
SOURCES = (
    ("ffmpeg-n8.0.tar.gz", "FFmpeg-n8.0", "dd4030dbfdc34d9ff255a116bdd1caade42500ac2981efa27f8b151cc54c7b9e"),
    ("lame-3.100.tar.gz", "lame-3.100", "ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"),
)
MIN_MACOS = "13.3"


def check_sources(directory: Path) -> list[Path]:
    archives = []
    for filename, _, expected in SOURCES:
        archive = directory / filename
        with archive.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        if digest != expected:
            raise ValueError(f"Source checksum mismatch: {filename}")
        archives.append(archive)
    return archives


def build(archives: list[Path], output_directory: Path, jobs: int) -> None:
    env = {
        "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": os.environ["HOME"],
        "LC_ALL": "C",
        "MACOSX_DEPLOYMENT_TARGET": MIN_MACOS,
        "ZERO_AR_DATE": "1",
    }
    output_directory.mkdir(parents=True, exist_ok=True)
    destinations = [output_directory / name for name in ("ffmpeg", "ffprobe")]
    for destination in destinations:
        if destination.exists() or destination.is_symlink():
            raise FileExistsError(destination)
    with tempfile.TemporaryDirectory(prefix="sonatario-ffmpeg-") as temporary:
        work = Path(temporary)
        for archive in archives:
            with tarfile.open(archive) as source:
                source.extractall(work, filter="data")
        ffmpeg, lame = [work / name for _, name, _ in SOURCES]
        prefix = work / "lame-static"
        subprocess.run(
            ["./configure", f"--prefix={prefix}", "--disable-frontend", "--disable-shared", "--enable-static"],
            cwd=lame, env=env, check=True,
        )
        subprocess.run(["make", f"-j{jobs}", "install"], cwd=lame, env=env, check=True)
        subprocess.run(
            [
                "./configure", "--arch=arm64", "--cc=clang", "--disable-autodetect",
                "--disable-debug", "--disable-doc", "--disable-ffplay", "--enable-ffprobe",
                "--disable-shared", "--enable-static", "--enable-libmp3lame",
                "--enable-zlib", "--enable-bzlib", "--enable-iconv", "--enable-securetransport",
                "--enable-audiotoolbox", "--enable-videotoolbox",
                f"--extra-cflags=-I../lame-static/include -mmacosx-version-min={MIN_MACOS}",
                f"--extra-ldflags=-L../lame-static/lib -mmacosx-version-min={MIN_MACOS}",
                "--extra-libs=-liconv",
                "--extra-version=sonatario", "--disable-stripping",
            ],
            cwd=ffmpeg, env=env, check=True,
        )
        subprocess.run(["make", f"-j{jobs}", "ffmpeg", "ffprobe"], cwd=ffmpeg, env=env, check=True)
        for destination in destinations:
            binary = ffmpeg / destination.name
            subprocess.run(["strip", "-x", str(binary)], env=env, check=True)
            with binary.open("rb") as source, destination.open("xb") as target:
                shutil.copyfileobj(source, target)
            destination.chmod(0o755)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, default=Path(__file__).resolve().parent / "sources")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        parser.error("Apple Silicon macOS is required")
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    build(check_sources(args.sources), args.output_dir.resolve(), args.jobs)


if __name__ == "__main__":
    main()
