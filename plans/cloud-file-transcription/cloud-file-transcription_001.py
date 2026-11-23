# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""验证云端文件转录；仅本机测试，不读取真实凭据或调用收费接口。"""
import argparse
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
TESTS = [
    "src/lib/cloud-asr.test.ts",
    "src/mock-tauri/handlers/cloud-asr.test.ts",
    "src/pages/settings/sections/cloud-asr.test.tsx",
    "src/pages/settings/sections/cloud-asr-recovery.test.tsx",
    "src/pages/main/components/media-model-picker-cloud.test.tsx",
    "src/pages/main/components/media-model-picker.test.tsx",
    "src/pages/main/hooks/use-transcribe-queue-cloud.test.ts",
    "src/pages/main/hooks/use-transcribe-queue.test.ts",
    "src/pages/main/hooks/use-project-edits.test.ts",
    "src/lib/transcripts-store.test.ts",
    "src/pages/main/components/idle-hero.test.tsx",
    "src/pages/main/hooks/use-media-composer.test.ts",
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("groups", nargs="*", choices=["native", "frontend", "checks"])
    parser.add_argument("--build", action="store_true")
    args = parser.parse_args()
    commands = {
        "native": [(ROOT, ["cargo", "test", "-p", "vibe", "--bin", "vibe", "cloud_asr", "--offline"])],
        "frontend": [(ROOT / "desktop", ["pnpm", "test", *TESTS])],
        "checks": [
            (ROOT / "desktop", ["pnpm", "exec", "tsc", "--noEmit"]),
            (ROOT, ["git", "diff", "--check"]),
        ],
    }
    selected = [command for group in dict.fromkeys(args.groups or commands) for command in commands[group]]
    if args.build:
        selected.append((ROOT / "desktop", ["pnpm", "exec", "tauri", "build", "--bundles", "app"]))
    for directory, argv in selected:
        print(" ".join(argv), flush=True)
        result = subprocess.run(argv, cwd=directory, timeout=1800, check=False)
        if result.returncode:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
