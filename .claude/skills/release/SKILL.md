---
name: release
description: 'Prepare and publish a Sonatario release in funkaikai/sonatario: inspect engine dependencies, update release notes, validate packages and signing, and publish only the requested release scope. Use when the user asks to cut, ship or publish a Sonatario release, or invokes /release.'
---

# Sonatario release

Use this workflow for `funkaikai/sonatario`. Never send Sonatario release notes, diagnostics, tags, or artifacts to the upstream Vibe repository. Real third-party download dependencies and their licenses remain intact.

Honor the user's requested version, platforms, release status, and deployment scope. Preparing a package does not authorize merging, publishing it, promoting a prerelease, or deploying a website. Use existing authorization where it already covers the action, and finish local preparation and validation before requesting any missing approval.

## 1. Inspect the current state

Read repository instructions and inspect the working tree, current branch, remotes, current version, and release configuration. Preserve unrelated work; do not switch branches or pull over local changes blindly.

```sh
git status --short --branch
git remote -v
git log -5 --oneline
```

Confirm that the destination is `https://github.com/funkaikai/sonatario`. Use `--repo funkaikai/sonatario` on GitHub CLI operations. Verify current repository settings rather than assuming upstream PR, signing, or deployment policies still apply.

Current Beta packaging targets Apple Silicon Mac with macOS 13.3+. Read `docs/releases/` and `QWEN.md` for the requested release; repository build matrices do not establish product support. Create any needed release branch with the repository's `dev_` prefix unless the user requests another name.

## 2. Resolve engine and package inputs

Inspect `.server-version`, `chore setup`, `chore server-build`, and the changes under `server/`. The setup task currently downloads fixed upstream `vibe-server` assets; publishing a server tag in this fork does not make setup consume it.

- With no required engine changes, keep the existing pin and download source.
- For local engine changes, build and validate the intended sidecar with `chore server-build`.
- If a new engine distribution source is needed, make the source and pin change explicit, verify the intended assets, and validate the desktop package before publication. Do not silently redirect all upstream dependencies.
- Preserve `vibe-server` asset names, compatibility identifiers, and third-party notices unless a separately validated migration requires changes.

Prepare the pinned media tools and DSH runtime using the existing scripts. For the Beta FFmpeg / FFprobe build and config overlay, follow `QWEN.md`.

## 3. Update the version and notes

Update the app version in `desktop/src-tauri/tauri.conf.json` and write the product release note under `docs/releases/`. The `release.yml` workflow requires a `release-notes` input naming a committed Markdown file in that directory. If the website changelog is also being updated, add its `i18n/changelog/<version>.md` entry separately. Change `.server-version` only when step 2 established the actual engine source and asset.

Write notes from the changes being released. Describe Sonatario behavior, relevant limits, supported platforms, and the actual signature status. Keep contributor credits and third-party acknowledgments. Do not reuse upstream release claims or unrelated issue references. Add translations according to the project's current translation workflow and the release scope.

The release workflow links its body to the selected notes file at the exact build commit: `https://github.com/funkaikai/sonatario/blob/<commit>/<release-notes-path>`. Verify that the file describes the intended package. Do not link Sonatario release notes to the upstream Vibe website.

## 4. Validate the package

Run the relevant frontend, Rust, type, and translation checks for the changes being released. Review the workflows and actual output names before triggering a release; use `Sonatario` app and installer names, not assumptions from an old Vibe release.

The published `sonatario-v3.2.2-beta.1` uses `Sonatario-3.2.2-beta.1-arm64.zip`, `SHA256SUMS`, and an FFmpeg source archive. Inspect the selected release's assets and choose the corresponding test target; do not assume an updater `.app.tar.gz` exists. Test other platforms only when explicitly included in the intended release scope.

Check the final package, not only the source configuration:

- Native engines, pinned media tools, and DSH runtime are the intended versions.
- No model weights are bundled: Whisper, Qwen, VAD, and diarization models remain separate runtime downloads or user-selected files.
- Bundled resources follow an explicit allowlist, with required third-party licenses.
- The app starts and the release's core transcription path works on each claimed platform.
- Existing configuration and project compatibility are preserved.

Record passed checks, failures, and any untested platforms. Do not claim a platform is verified because its source compiles.

## 5. Signing and release publication

Inspect the current `release.yml` inputs before running it and provide the reviewed `release-notes` path. Set signing options only when the project's own credentials and signing service are configured and the requested release includes that signing method.

For Windows signing, use the existing `scripts/sign.py` workflow only with the maintainer's configured service. Never print `.env.local`, credentials, or startup output containing a signing secret. Verify the actual Sonatario executable and installer signatures. If a service was started for this task, stop only that owned process afterward.

For macOS, verify the final app signature and, when claimed, Developer ID notarization and stapling. An ad-hoc signature is not notarization. If signing is unavailable, report it and describe the package accurately; do not publish a claim that verification passed.

Within the authorized scope, push the reviewed release branch or tag to this repository, create or update the PR if needed, and run the chosen release workflow. Check required CI before merging. Do not overwrite existing tags or artifacts to hide failures.

Track the resulting run and inspect the uploaded assets, tag, release body, and download links. Verify every platform included in the release. Report the release and run URLs from `funkaikai/sonatario`.

## 6. Promotion and website

Keep a Beta as a prerelease unless the user requested promotion. Do not mark it Latest or turn on automatic updates as an incidental cleanup: current updater endpoints are empty and updater artifacts are disabled.

Deploy the website only when it is part of the requested publication. Inspect the configured hosting target; `website.yml` deploys GitHub Pages only when Pages is enabled. A green build with deployment skipped is not a live website update. Verify the actual published Sonatario page and its download links before reporting deployment complete.
