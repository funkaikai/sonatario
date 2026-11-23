# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""离线验证专用启动器隔离、参数透传及安装包安全边界；不读取真实凭据。"""

import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("install_vibe_codex", ROOT / "scripts/install_vibe_codex.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="vibe-isolation-check-") as tmp:
        root = Path(tmp) / "Vibe with spaces"
        binary = root / "releases" / installer.VERSION / "codex"
        binary.parent.mkdir(parents=True)
        binary.write_text('''#!/bin/sh
test "$#" -eq 2
test "$1" = 'argument with spaces'
test "$2" = '-c'
test -z "${OPENAI_API_KEY+x}${OPENAI_BASE_URL+x}${CODEX_API_KEY+x}${CODEX_ACCESS_TOKEN+x}"
printf '%s\\n' "$CODEX_HOME" "$HOME" "$https_proxy"
''')
        binary.chmod(0o755)
        entry = root / "bin/codex"
        entry.parent.mkdir()
        entry.write_text(installer.launcher())
        entry.chmod(0o755)
        env = dict(os.environ, CODEX_HOME="/synthetic/global-home", OPENAI_API_KEY="synthetic",
                   OPENAI_BASE_URL="https://example.test", CODEX_API_KEY="synthetic", CODEX_ACCESS_TOKEN="synthetic",
                   https_proxy="http://127.0.0.1:7890")
        result = subprocess.run([str(entry), "argument with spaces", "-c"], env=env, check=True,
                                capture_output=True, text=True, timeout=5)
        assert result.stdout.splitlines() == [str(root.resolve() / "home"), os.environ["HOME"], "http://127.0.0.1:7890"]

        archive = Path(tmp) / "unsafe.tgz"
        with tarfile.open(archive, "w:gz") as output:
            member = tarfile.TarInfo(installer.BINARY_MEMBER)
            member.type = tarfile.SYMTYPE
            member.linkname = "/outside/codex"
            output.addfile(member)
        try:
            installer.extract_binary(archive, Path(tmp) / "escaped")
            raise AssertionError("symlink binary was accepted")
        except ValueError:
            pass
        with tarfile.open(archive, "w:gz") as output:
            member = tarfile.TarInfo("../../escaped")
            member.size = 3
            output.addfile(member, io.BytesIO(b"bad"))
        try:
            installer.extract_binary(archive, Path(tmp) / "escaped")
            raise AssertionError("path traversal archive was accepted")
        except ValueError:
            pass
        assert not (Path(tmp) / "escaped").exists()
        try:
            installer.install(archive, archive, root / "reject-integrity")
            raise AssertionError("unverified archive was accepted")
        except ValueError as error:
            assert "SHA512" in str(error)
    print(json.dumps({"launcher_isolated": True, "arguments_preserved": True, "proxy_preserved": True,
                      "invalid_archives_rejected": True}))


if __name__ == "__main__":
    main()
