#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = ["pyyaml==6.0.3"]
# ///
"""Release selection and workflow validation without installing or publishing anything."""

import importlib.util
import itertools
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("assets", ROOT / "scripts/select_release_assets.py")
assets = importlib.util.module_from_spec(spec)
spec.loader.exec_module(assets)


def release(*names):
    return {"assets": [{"name": name} for name in names]}


class ReleaseSelection(unittest.TestCase):
    def test_current_beta_excludes_sources_and_checksums(self):
        result = assets.select_assets(release(
            "Sonatario-3.2.2-beta.1-arm64.zip",
            "Sonatario-3.2.2-beta.1-ffmpeg-source.tar.gz",
            "Sonatario-3.2.2-beta.1-SHA256SUMS.txt",
        ))
        self.assertEqual(result["include"], [{
            "platform": "macos-arm64", "runner": "macos-14",
            "asset": "Sonatario-3.2.2-beta.1-arm64.zip", "kind": "zip",
        }])

    def test_tauri_platforms_and_dmg_without_updater_artifacts(self):
        names = ["Sonatario_3.3.0_aarch64.dmg", "Sonatario_3.3.0_x64.dmg",
                 "Sonatario_3.3.0_amd64.deb", "Sonatario_3.3.0_arm64.deb",
                 "Sonatario_3.3.0_x64-setup.exe", "Sonatario_aarch64.app.tar.gz"]
        result = assets.select_assets(release(*names))["include"]
        self.assertEqual(len(result), 5)
        arm = next(row for row in result if row["platform"] == "macos-arm64")
        self.assertEqual(arm["kind"], "dmg")
        self.assertEqual({row["asset"] for row in result}, set(names[:-1]))

    def test_rejects_upstream_or_non_app_releases(self):
        for name in ["vibe_aarch64.app.tar.gz", "vibe-server-linux-amd64", "Sonatario-source.tar.gz"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                assets.select_assets(release(name))

    def test_no_arbitrary_shell_or_path_in_asset_names(self):
        for name in ["../Sonatario-3.2.2-arm64.zip", "Sonatario-$(id)-arm64.zip", "Sonatario-3.2.2-arm64.zip\nx"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                assets.select_assets(release(name))

    def test_ambiguous_architecture_fails_instead_of_testing_wrong_version(self):
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            assets.select_assets(release("Sonatario_3.2.2_x64.dmg", "Sonatario_3.3.0_x64.dmg"))

    def test_asset_order_does_not_change_preferred_format(self):
        names = ["Sonatario_3.2.2_x64.dmg", "Sonatario_3.3.0_x64.dmg", "Sonatario_3.3.0_x64.zip"]
        for order in itertools.permutations(names):
            with self.subTest(order=order):
                result = assets.select_assets(release(*order))
                self.assertEqual(result["include"][0]["asset"], names[2])


class Workflows(unittest.TestCase):
    def test_shell_blocks_parse(self):
        for name in ["release.yml", "test-release.yml"]:
            workflow = yaml.safe_load((ROOT / ".github/workflows" / name).read_text())
            for job in workflow["jobs"].values():
                for step in job["steps"]:
                    if "run" in step and step.get("shell", "bash") == "bash":
                        check = subprocess.run(["bash", "-n"], input=step["run"], text=True, capture_output=True)
                        self.assertEqual(check.returncode, 0, f"{step['name']}: {check.stderr}")

    def test_release_notes_accept_committed_file_and_reject_escape(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/release.yml").read_text())
        step = next(s for s in workflow["jobs"]["publish-tauri"]["steps"] if s.get("id") == "notes")
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "output"
            env = dict(os.environ, GITHUB_OUTPUT=str(output), GITHUB_REPOSITORY="funkaikai/sonatario",
                       GITHUB_SERVER_URL="https://github.com", GITHUB_SHA="test-commit")
            for notes, succeeds in [("docs/releases/3.2.2-beta.1.md", True),
                                    ("docs/releases/../../LICENSE", False),
                                    ("docs/releases/missing.md", False)]:
                result = subprocess.run(["bash", "-e", "-c", step["run"]], cwd=ROOT,
                                        env=dict(env, RELEASE_NOTES=notes), capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, succeeds, result.stderr)
            self.assertEqual(output.read_text().strip(),
                             "url=https://github.com/funkaikai/sonatario/blob/test-commit/docs/releases/3.2.2-beta.1.md")


if __name__ == "__main__":
    unittest.main()
