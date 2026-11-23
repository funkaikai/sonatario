# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""为 macOS Apple Silicon 的 Sonatario 安装固定版本 Codex，不修改全局 CLI 或登录态。"""

import argparse
import base64
import hashlib
import os
from pathlib import Path, PurePosixPath
import platform
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request

VERSION = "0.165.0"
PACKAGE_URL = f"https://registry.npmjs.org/@openai/codex/-/codex-{VERSION}-darwin-arm64.tgz"
PACKAGE_SHA512 = "MQ/Z0Xw9v08DHunnzodi9NwA844MI3+RO72IM8o0Lr/UemnlEoBMCxpojstxX6mf5ZQwUrIg0yekDd9cFZ29hg=="
BINARY_MEMBER = "package/vendor/aarch64-apple-darwin/bin/codex"
LICENSE_URL = f"https://raw.githubusercontent.com/openai/codex/rust-v{VERSION}/LICENSE"
LICENSE_SHA256 = "d17f227e4df5da1600391338865ce0f3055211760a36688f816941d58232d8dc"
MAX_BYTES = 256 * 1024 * 1024


def digest(path: Path, algorithm: str) -> bytes:
    with path.open("rb") as source:
        return hashlib.file_digest(source, algorithm).digest()


def download(url: str, target: Path, proxy: str | None, limit: int) -> None:
    handlers = [urllib.request.ProxyHandler({"http": proxy, "https": proxy})] if proxy else []
    opener = urllib.request.build_opener(*handlers)
    request = urllib.request.Request(url, headers={"User-Agent": "sonatario-codex-setup/1"})
    with opener.open(request, timeout=45) as response, target.open("xb") as output:
        size = 0
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > limit:
                raise ValueError("下载超过大小上限")
            output.write(chunk)


def extract_binary(archive: Path, output: Path) -> None:
    # Never use extractall: discard resources, links and arbitrary paths from the package.
    with tarfile.open(archive, "r:gz") as source:
        found = False
        for member in source:
            if str(PurePosixPath(member.name)) != BINARY_MEMBER:
                continue
            if found or not member.isfile() or not 0 < member.size <= MAX_BYTES:
                raise ValueError("平台包中的 Codex 可执行文件无效")
            content = source.extractfile(member)
            if content is None:
                raise ValueError("平台包缺少 Codex 内容")
            with content, output.open("xb") as target:
                shutil.copyfileobj(content, target)
            found = True
        if not found:
            raise ValueError("平台包未包含预期的 Codex 可执行文件")
    output.chmod(0o755)


def launcher() -> str:
    return f'''#!/bin/sh
# Sonatario 专用入口：程序、登录和配置独立；保留系统管理策略、证书和代理。
set -eu
sonatario_codex_root=$(CDPATH= cd -- "${{0%/*}}/.." && pwd -P)
unset OPENAI_API_KEY OPENAI_BASE_URL CODEX_API_KEY CODEX_ACCESS_TOKEN
export CODEX_HOME="$sonatario_codex_root/home"
umask 077
exec "$sonatario_codex_root/releases/{VERSION}/codex" "$@"
'''


def private_directory(path: Path) -> None:
    if path.is_symlink() or (path.exists() and not path.is_dir()):
        raise ValueError(f"安装路径不是普通目录：{path}")
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.chmod(0o700)


def install(archive: Path, license_file: Path, root: Path) -> Path:
    if digest(archive, "sha512") != base64.b64decode(PACKAGE_SHA512):
        raise ValueError("Codex 平台包 SHA512 校验失败")
    if digest(license_file, "sha256").hex() != LICENSE_SHA256:
        raise ValueError("Codex LICENSE SHA256 校验失败")
    # Reject symlink parents too, so an installer path cannot escape the selected tree.
    if any(parent.is_symlink() for parent in [root, *root.parents]):
        raise ValueError("安装目录不得经过符号链接")
    private_directory(root)
    releases = root / "releases"
    private_directory(releases)
    destination = releases / VERSION
    with tempfile.TemporaryDirectory(prefix=".install-", dir=releases) as tmp:
        staging = Path(tmp)
        extract_binary(archive, staging / "codex")
        shutil.copyfile(license_file, staging / "LICENSE")
        result = subprocess.run([str(staging / "codex"), "--version"], capture_output=True, text=True, timeout=15, check=True)
        if result.stdout.strip() != f"codex-cli {VERSION}":
            raise ValueError("下载的 Codex 版本不符合预期")
        if destination.exists() or destination.is_symlink():
            if destination.is_symlink() or not destination.is_dir():
                raise ValueError("拒绝覆盖非普通版本目录")
            installed = destination / "codex"
            if not installed.is_file() or installed.is_symlink() or digest(installed, "sha256") != digest(staging / "codex", "sha256"):
                raise ValueError("已有同版本安装内容不同，请检查后选择新安装目录")
        else:
            os.rename(staging, destination)
    home = root / "home"
    private_directory(home)
    config = home / "config.toml"
    if config.is_symlink():
        raise ValueError("拒绝写入链接配置")
    if not config.exists():
        with config.open("x") as target:
            target.write('cli_auth_credentials_store = "file"\nforced_login_method = "api"\n')
        config.chmod(0o600)
    binaries = root / "bin"
    private_directory(binaries)
    output = binaries / "codex"
    if output.is_symlink():
        raise ValueError("拒绝覆盖启动器符号链接")
    with tempfile.NamedTemporaryFile(mode="w", dir=binaries, prefix=".launcher-", delete=False) as target:
        temporary = Path(target.name)
        target.write(launcher())
    try:
        temporary.chmod(0o755)
        os.replace(temporary, output)
    finally:
        temporary.unlink(missing_ok=True)
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.home() / "Library/Application Support/com.funkaikai.vibe-qwen/agents/codex")
    parser.add_argument("--archive", type=Path, help="本地平台包，仍必须通过固定 SHA512 校验")
    parser.add_argument("--license", type=Path, help="本地 LICENSE，仍必须通过固定 SHA256 校验")
    parser.add_argument("--proxy", help="例如 http://127.0.0.1:7890，仅作用于本次下载")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() not in ("arm64", "aarch64"):
        parser.error("目前仅提供 macOS Apple Silicon 的固定版本安装")
    root = args.root.expanduser().absolute()
    with tempfile.TemporaryDirectory(prefix="sonatario-codex-download-") as temporary:
        working = Path(temporary)
        archive = args.archive or working / "codex.tgz"
        license_file = args.license or working / "LICENSE"
        if not args.archive:
            print(f"下载 Sonatario 专用 Codex {VERSION} 平台包…", flush=True)
            download(PACKAGE_URL, archive, args.proxy, MAX_BYTES)
        if not args.license:
            download(LICENSE_URL, license_file, args.proxy, 64 * 1024)
        executable = install(archive, license_file, root)
    print(f"已安装：{executable}\n配置目录：{root / 'home'}")
    print('认证配置：在 Sonatario「设置 → AI 助手 → Codex」中填写 API Key 和 Base URL。')


if __name__ == "__main__":
    main()
