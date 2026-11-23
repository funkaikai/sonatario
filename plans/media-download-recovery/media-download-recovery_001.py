# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""验证下载恢复与 B 站会话凭据；默认不联网、不读取用户凭据。"""
import argparse
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
FRONTEND_TESTS = [
    "src/lib/media-auth.test.ts",
    "src/pages/settings/sections/media-auth.test.tsx",
    "src/pages/main/components/idle-hero.test.tsx",
    "src/lib/media-download.test.ts",
    "src/pages/main/hooks/use-media-composer.test.ts",
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="*", choices=["frontend", "rust", "checks"])
    args = parser.parse_args()
    commands = {
        "frontend": [(ROOT / "desktop", ["pnpm", "test", *FRONTEND_TESTS])],
        "rust": [(ROOT, ["cargo", "test", "-p", "vibe", "cmd::media", "--offline"])],
        "checks": [
            (ROOT / "desktop", ["pnpm", "exec", "tsc", "--noEmit"]),
            (ROOT, ["git", "diff", "--check"]),
        ],
    }
    for group in dict.fromkeys(args.groups or commands):
        for directory, argv in commands[group]:
            print(f"[{group}] {' '.join(argv)}", flush=True)
            result = subprocess.run(argv, cwd=directory, timeout=1800, check=False)
            if result.returncode:
                return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
