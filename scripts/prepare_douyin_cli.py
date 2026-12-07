# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Prepare the pinned Douyin executable for embedding in the desktop app."""

import argparse
from dataclasses import dataclass
import os
from pathlib import Path
import platform
import shutil
import stat
import tarfile
import tempfile
import zipfile

from prepare_dsh import BINARY_DIR, download_archive, sha256


VERSION = "1.0.12"
CDNS = ("lf-aihub.douyinpic.com", "lf-cdn-tos.bytescm.com")
MAX_SIZE = 64 * 1024 * 1024


@dataclass(frozen=True)
class Release:
    platform: str
    archive_hash: str
    binary_hash: str


# Archive digests from the official SHA256SUMS-1.0.12. Binary digests from
# those verified archives let repeat builds validate the staged file offline.
TARGETS = {
    "aarch64-apple-darwin": Release(
        "darwin-arm64", "fdf9dba0a5b3831c256dc6ac3dc3bf87d56c0c89b132ba08a1944ccd84f4138a",
        "c7d25487ed6c75ed94be2e386582d5482f3b75e7b61e3681f6657ea7de6176bf",
    ),
    "x86_64-apple-darwin": Release(
        "darwin-amd64", "9c9d56f3c1d2b1f4f435a076843754f432bfeef33695582338678156ea8f11a0",
        "4cd21609f0302abe713ff3b9db692f0271a4d3e8f24a3440f942f346aee01003",
    ),
    "aarch64-unknown-linux-gnu": Release(
        "linux-arm64", "b29a543193581d004aff43f239304b319cb955bda3e6ba58082033211883faf8",
        "5b1c0f7b8c2d0e98b04e9f9f4b025bc7a8b0cd6ebff4afe08ab11379fb76b70e",
    ),
    "x86_64-unknown-linux-gnu": Release(
        "linux-amd64", "a8b0ab5a509578f9fcf4fa7539afb4931a71bdec45dd77859fd4316bb6ca7cf1",
        "fb01fbaaed5d8bb638c1f20701897f5d7d8102a9492298110ae8c92e256df6f8",
    ),
    "aarch64-pc-windows-msvc": Release(
        "windows-arm64", "6fe392cb02bf2249c0b803df9fff40362c45b9cdfc01788a1ad624b8c88c9643",
        "e9926090d3086d3049248451a8259562b7965dcf91b32122077e5205c7117771",
    ),
    "x86_64-pc-windows-msvc": Release(
        "windows-amd64", "4b591df97558135e681aa449396fe9a629fae6fb9c3b1d02972c873ac85ce77b",
        "9966f2c4e3ad347a84383c18e7009e090385babce2144546cdafd7846aa8f22c",
    ),
}


def host_target() -> str:
    arch = {"arm64": "aarch64", "amd64": "x86_64"}.get(platform.machine().lower(), platform.machine().lower())
    system = {"Darwin": "apple-darwin", "Windows": "pc-windows-msvc", "Linux": "unknown-linux-gnu"}
    return f"{arch}-{system.get(platform.system(), 'unsupported')}"


def extract_binary(archive: Path, output: Path, executable: str) -> None:
    # Only this literal member is copied, and archive paths are never used as destinations.
    if executable.endswith(".exe"):
        with zipfile.ZipFile(archive) as source:
            entry = source.getinfo(executable)
            if not stat.S_ISREG(entry.external_attr >> 16) or not 0 < entry.file_size <= MAX_SIZE:
                raise ValueError("Unexpected executable in Douyin CLI ZIP")
            with source.open(entry) as binary, output.open("xb") as dest:
                shutil.copyfileobj(binary, dest)
    else:
        with tarfile.open(archive, "r:gz") as source:
            entry = source.getmember(executable)
            if not entry.isfile() or not 0 < entry.size <= MAX_SIZE:
                raise ValueError("Unexpected executable in Douyin CLI archive")
            with source.extractfile(entry) as binary, output.open("xb") as dest:
                shutil.copyfileobj(binary, dest)


def stage(target: str, local_archive: Path | None, output_dir: Path) -> Path:
    release = TARGETS[target]
    windows = release.platform.startswith("windows-")
    suffix = ".exe" if windows else ""
    sidecar = output_dir / f"sonatario-douyin-{target}{suffix}"
    if local_archive is None and not sidecar.is_symlink() and sidecar.is_file() and sha256(sidecar) == release.binary_hash:
        sidecar.chmod(0o755)
        return sidecar

    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output_dir, prefix=".douyin-") as directory:
        work = Path(directory)
        archive = local_archive
        if archive is None:
            extension = "zip" if windows else "tar.gz"
            name = f"douyin-open-cli-{VERSION}-{release.platform}.{extension}"
            archive = work / name
            urls = tuple(f"https://{host}/obj/developer/douyin-open-cli/{name}" for host in CDNS)
            download_archive(urls, archive)
        if not archive.is_file() or archive.stat().st_size > MAX_SIZE or sha256(archive) != release.archive_hash:
            raise ValueError("Douyin CLI archive does not match the pinned release")
        output = work / sidecar.name
        extract_binary(archive, output, f"douyin-open-cli{suffix}")
        if sha256(output) != release.binary_hash:
            raise ValueError("Douyin CLI executable does not match the pinned release")
        output.chmod(0o755)
        os.replace(output, sidecar)
    return sidecar


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", choices=TARGETS, default=os.getenv("TAURI_ENV_TARGET_TRIPLE") or host_target())
    parser.add_argument("--archive", type=Path, help="Use an existing copy of the pinned official archive")
    args = parser.parse_args()
    if args.target not in TARGETS:
        parser.error(f"Unsupported Douyin CLI target: {args.target}")
    print(f"Prepared Douyin CLI {VERSION}: {stage(args.target, args.archive, BINARY_DIR)}")


if __name__ == "__main__":
    main()
