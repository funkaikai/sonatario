# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Prepare the pinned DeepSeek Harness runtime for the macOS bundle."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tarfile
import tempfile
from urllib.request import Request, urlopen


SCRIPTS = Path(__file__).resolve().parent
BINARY_DIR = SCRIPTS.parent / "desktop" / "src-tauri" / "binaries"
SOURCE = SCRIPTS / "dsh-runtime"
NODE_VERSION = "22.22.0"
TARGETS = {
    "aarch64-apple-darwin": ("arm64", "2bd596bbfc4a275ceb8721a5954ee97daea5ebe673e96a185ebd732f6fb023ac"),
    "x86_64-apple-darwin": ("x64", "48bc437e00e0c1483da34c21dca196efcb8d22e5dcb0bc7c65386afb00fabb85"),
}
DSH_ENTRY = Path("node_modules/@deepseek-ai/dsh/lib/bin.js")
BUILD_INPUTS = ("package.json", "pnpm-lock.yaml", "launcher.sh")
WEIGHT_EXTENSIONS = {
    ".bin", ".gguf", ".ggml", ".onnx", ".ort", ".safetensors", ".pt",
    ".pth", ".npz", ".tflite", ".mlmodel", ".ckpt", ".nemo", ".h5",
}


def sha256(path: Path) -> str:
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def stage_node(runtime: Path, architecture: str, digest: str, local_archive: Path | None) -> None:
    name = f"node-v{NODE_VERSION}-darwin-{architecture}"
    archive = local_archive or runtime.parent / f"{name}.tar.xz"
    if local_archive is None:
        url = f"https://nodejs.org/dist/v{NODE_VERSION}/{name}.tar.xz"
        req = Request(url, headers={"User-Agent": "Sonatario-build/1"})
        with urlopen(req, timeout=60) as response, archive.open("xb") as output:
            maximum_size = 64 * 1024 * 1024
            while chunk := response.read(1024 * 1024):
                if output.tell() + len(chunk) > maximum_size:
                    raise ValueError("Node.js release archive exceeds the size limit")
                output.write(chunk)
    if sha256(archive) != digest:
        raise ValueError("Node.js release archive does not match the pinned SHA-256")
    with tarfile.open(archive, "r:xz") as source:
        for member, filename, mode in (
            ("bin/node", "node", 0o755),
            ("LICENSE", "NODE-LICENSE", 0o644),
        ):
            entry = source.getmember(f"{name}/{member}")
            if not entry.isfile():
                raise ValueError(f"Unexpected Node.js archive entry: {member}")
            contents = source.extractfile(entry)
            assert contents is not None
            destination = runtime / filename
            with contents, destination.open("xb") as output:
                shutil.copyfileobj(contents, output)
            destination.chmod(mode)


def stage_packages(runtime: Path, architecture: str) -> None:
    for filename in ("package.json", "pnpm-lock.yaml"):
        shutil.copyfile(SOURCE / filename, runtime / filename)
    (runtime / "pnpm-workspace.yaml").write_text(
        f"packages: ['.']\nsupportedArchitectures:\n  os: [darwin]\n  cpu: [{architecture}]\n",
        encoding="utf-8",
    )
    subprocess.run(
        [
            "pnpm", "install", "--prod", "--frozen-lockfile", "--ignore-scripts",
            "--config.node-linker=hoisted", "--registry", "https://registry.npmjs.org",
        ],
        cwd=runtime,
        check=True,
    )
    node_modules = runtime / "node_modules"
    # These files describe the build machine and have no runtime use.
    for filename in ("pnpm-lock.yaml", "pnpm-workspace.yaml"):
        (runtime / filename).unlink()
    for filename in (".modules.yaml", ".pnpm-workspace-state.json"):
        (node_modules / filename).unlink(missing_ok=True)
    shutil.rmtree(node_modules / ".pnpm", ignore_errors=True)
    # Sonatario runs DSH for text only. These optional native packages are used for images.
    for name in (f"sharp-darwin-{architecture}", f"sharp-libvips-darwin-{architecture}"):
        package = node_modules / "@img" / name
        if package.exists():
            shutil.rmtree(package)
    for directory, directories, files in os.walk(runtime):
        for name in directories + files:
            path = Path(directory) / name
            if path.is_symlink() and not path.resolve(strict=True).is_relative_to(runtime):
                raise ValueError(f"DSH dependency links outside of its runtime: {path.relative_to(runtime)}")
        for name in files:
            path = Path(directory) / name
            if path.suffix.lower() in WEIGHT_EXTENSIONS or ".mlmodelc" in str(path.relative_to(runtime)):
                raise ValueError(f"Model weight files must stay out of the installer: {path.relative_to(runtime)}")


def smoke_test(launcher: Path, work: Path, version: str) -> None:
    with tempfile.TemporaryDirectory(prefix="dsh-test-", dir=work) as sandbox:
        environment = {"HOME": sandbox, "DSH_HOME": sandbox, "PATH": "/usr/bin:/bin", "TMPDIR": sandbox}
        result = subprocess.run(
            [launcher, "--version"], cwd=sandbox, env=environment,
            capture_output=True, text=True, check=True, timeout=30,
        )
        if result.stdout.strip() != version:
            raise ValueError(f"Expected DSH {version}, got {result.stdout.strip()}")
        subprocess.run(
            [launcher, "--profile", "headless", "--help"], cwd=sandbox, env=environment,
            stdout=subprocess.DEVNULL, check=True, timeout=30,
        )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    default_target = "aarch64-apple-darwin" if platform.machine() == "arm64" else "x86_64-apple-darwin"
    parser.add_argument("--target", choices=TARGETS, default=default_target)
    parser.add_argument("--node-archive", type=Path, help="Use a local Node.js archive with the pinned SHA-256")
    args = parser.parse_args()
    if platform.system() != "Darwin":
        parser.error("DSH is staged on macOS")

    architecture, node_digest = TARGETS[args.target]
    version = json.loads((SOURCE / "package.json").read_text())["dependencies"]["@deepseek-ai/dsh"]
    fingerprint = "\n".join(
        (args.target, node_digest, sha256(Path(__file__)), *(sha256(SOURCE / name) for name in BUILD_INPUTS))
    )
    destination = BINARY_DIR / "dsh-runtime"
    launcher = destination / "dsh"
    stamp = BINARY_DIR / ".dsh-runtime-build"
    BINARY_DIR.mkdir(parents=True, exist_ok=True)
    if (
        stamp.is_file() and stamp.read_text() == fingerprint and os.access(launcher, os.X_OK)
        and os.access(destination / "node", os.X_OK) and (destination / DSH_ENTRY).is_file()
    ):
        return

    with tempfile.TemporaryDirectory(prefix=".dsh-", dir=BINARY_DIR) as work:
        staging = Path(work)
        runtime = staging / "dsh-runtime"
        runtime.mkdir()
        stage_node(runtime, architecture, node_digest, args.node_archive)
        stage_packages(runtime, architecture)
        staged_launcher = runtime / "dsh"
        shutil.copyfile(SOURCE / "launcher.sh", staged_launcher)
        staged_launcher.chmod(0o755)
        if args.target == default_target:
            smoke_test(staged_launcher, staging, version)
        if destination.exists():
            os.replace(destination, staging / "previous-runtime")
        os.replace(runtime, destination)
        stamp.write_text(fingerprint)
    print(f"Prepared DSH {version} with Node.js {NODE_VERSION} for {args.target}")


if __name__ == "__main__":
    main()
