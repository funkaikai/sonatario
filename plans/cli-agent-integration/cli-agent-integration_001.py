# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""验证 CLI Agent 集成；默认只运行假 CLI/受控协议测试，不调用真实模型。"""

import argparse
from pathlib import Path
import shlex
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
TESTS = [
    "src/lib/ai/ai.test.ts",
    "src/lib/media-input.test.ts",
    "src/pages/settings/sections/ai.test.tsx",
    "src/pages/settings/sections/ai-prompt.test.tsx",
    "src/mock-tauri/handlers/agents.test.ts",
    "src/pages/main/hooks/use-media-composer.test.ts",
    "src/lib/transcription-harness.test.ts",
    "src/pages/main/page.test.tsx",
    "src/pages/main/hooks/use-summaries.test.ts",
    "src/pages/main/hooks/use-summaries-agent.test.ts",
    "src/pages/main/components/idle-hero.test.tsx",
]


def command(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise ValueError(f"缺少命令 {name}，请加入 PATH。")
    return found


def steps(group: str, offline: bool) -> list[tuple[list[str], Path]]:
    if group == "frontend":
        return [([command("pnpm"), "test", *TESTS], ROOT / "desktop")]
    if group == "checks":
        return [
            ([command("pnpm"), "exec", "tsc", "--noEmit"], ROOT / "desktop"),
            ([command("git"), "diff", "--check"], ROOT),
        ]
    args = [command("cargo"), "test", "-p", "vibe", "agents"]
    if offline:
        args.append("--offline")
    return [(args, ROOT)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="*", choices=["frontend", "rust", "checks"])
    parser.add_argument("--offline", action="store_true", help="Cargo 仅用已缓存依赖。")
    parser.add_argument("--timeout", type=int, default=1800, help="每条命令超时秒数。")
    args = parser.parse_args()
    if args.timeout < 1:
        parser.error("--timeout 必须为正整数。")
    try:
        commands = [item for group in dict.fromkeys(args.groups or ["frontend", "rust", "checks"]) for item in steps(group, args.offline)]
    except ValueError as error:
        parser.error(str(error))
    for argv, directory in commands:
        print(f"\n[{directory.relative_to(ROOT)}] {shlex.join(argv)}", flush=True)
        try:
            result = subprocess.run(argv, cwd=directory, timeout=args.timeout, check=False)
        except subprocess.TimeoutExpired:
            print("验证超时。", file=sys.stderr)
            return 124
        except OSError as error:
            print(f"无法启动验证：{error.strerror}", file=sys.stderr)
            return 1
        if result.returncode:
            return result.returncode if result.returncode > 0 else 1
    print("\n所选验证组全部通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
