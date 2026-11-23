# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""验证内置转录校对与阅读稿；真实 CLI 调用需要显式指定，只发送合成文稿。"""
import argparse
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
TESTS = [
    "src/lib/ai/reading-draft.test.ts",
    "src/pages/main/hooks/use-proofreading.test.ts",
    "src/pages/main/hooks/use-project-edits.test.ts",
    "src/pages/main/hooks/use-transcribe-queue.test.ts",
    "src/lib/transcripts-store.test.ts",
    "src/lib/transcript-export.test.ts",
    "src/pages/main/components/reading-draft-view.test.tsx",
    "src/pages/main/components/session-view.test.tsx",
    "src/pages/main/components/transcript-export-dialog.test.tsx",
    "src/pages/main/hooks/use-transcript-export.test.ts",
    "src/mock-tauri/handlers/agents.test.ts",
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="*", choices=["frontend", "checks"])
    parser.add_argument("--real-cli", choices=["claude", "codex", "gemini", "opencode"])
    parser.add_argument("--build", action="store_true")
    args = parser.parse_args()
    commands = {
        "frontend": [(ROOT / "desktop", ["pnpm", "test", *TESTS])],
        "checks": [
            (ROOT / "desktop", ["pnpm", "exec", "tsc", "--noEmit"]),
            (ROOT, ["git", "diff", "--check"]),
        ],
    }
    selected = [command for group in dict.fromkeys(args.groups or commands) for command in commands[group]]
    if args.real_cli:
        selected.append((ROOT, ["cargo", "test", "-p", "vibe", "local_reading_smoke", "--offline", "--", "--ignored", "--nocapture"]))
    if args.build:
        selected.append((ROOT / "desktop", ["pnpm", "exec", "tauri", "build", "--bundles", "app"]))
    environment = os.environ.copy()
    if args.real_cli:
        environment["VIBE_AGENT_SMOKE"] = args.real_cli
    for directory, argv in selected:
        print(" ".join(argv), flush=True)
        result = subprocess.run(argv, cwd=directory, env=environment, timeout=1800, check=False)
        if result.returncode:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
