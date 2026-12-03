#!/usr/bin/env python3
"""Select installable Sonatario assets for release smoke tests (no network or writes)."""

import json
import re
import sys


def select_assets(release: dict) -> dict:
    """Return one preferred asset per OS/architecture; ignore sources and checksums."""
    candidates = {}
    platforms = {
        "macos-arm64": "macos-14",
        "macos-x64": "macos-15-intel",
        "linux-amd64": "ubuntu-24.04",
        "linux-arm64": "ubuntu-24.04-arm",
        "windows-x64": "windows-latest",
    }
    for asset in release.get("assets", []):
        name = asset["name"]
        # Release names enter shell environments later: accept filenames only.
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name):
            continue
        platform = kind = None
        # Current Beta uses Sonatario-3.2.2-beta.1-arm64.zip; Tauri uses underscores.
        mac = re.fullmatch(
            r"Sonatario[-_](?:[0-9][A-Za-z0-9._-]*[-_])?(arm64|aarch64|x64)\.(zip|dmg|app\.tar\.gz)",
            name, re.IGNORECASE,
        )
        linux = re.fullmatch(r"Sonatario_[0-9][A-Za-z0-9._-]*_(amd64|arm64)\.deb", name, re.IGNORECASE)
        windows = re.fullmatch(r"Sonatario_[0-9][A-Za-z0-9._-]*_x64-setup\.exe", name, re.IGNORECASE)
        if mac:
            platform = "macos-x64" if mac[1].lower() == "x64" else "macos-arm64"
            kind = mac[2].lower()
        elif linux:
            platform, kind = f"linux-{linux[1].lower()}", "deb"
        elif windows:
            platform, kind = "windows-x64", "exe"
        if platform is None:
            continue
        candidate = {"platform": platform, "runner": platforms[platform], "asset": name, "kind": kind}
        candidates.setdefault(platform, {})[name] = candidate
    if not candidates:
        raise ValueError("No supported Sonatario application assets found in this release")
    selected = {}
    priority = {"zip": 0, "dmg": 1, "app.tar.gz": 2, "deb": 0, "exe": 0}
    for platform, by_name in candidates.items():
        preferred = min(priority[row["kind"]] for row in by_name.values())
        best = [row for row in by_name.values() if priority[row["kind"]] == preferred]
        if len(best) != 1:
            raise ValueError(f"Ambiguous assets for {platform}: {', '.join(sorted(row['asset'] for row in best))}")
        selected[platform] = best[0]
    return {"include": [selected[key] for key in sorted(selected)]}


if __name__ == "__main__":
    print(json.dumps(select_assets(json.load(sys.stdin))))
