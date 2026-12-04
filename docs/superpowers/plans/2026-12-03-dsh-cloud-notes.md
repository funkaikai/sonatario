# DSH Cloud Notes Implementation Plan

> **For agentic workers:** Implement the runtime, provider, and UI in parallel against the contracts below. The coordinator owns native IPC, scheduling, and integration.

**Goal:** Connect the bundled Feishu CLI with user authorization, create a dedicated Wiki through DSH, and synchronize saved transcripts and editable notes.

**Architecture:** A pinned, isolated DSH runtime invokes allowlisted commands of the bundled CLI using typed task data. Sonatario persists connection identity, operation IDs, the last verified remote state, and in-flight work. The note editor uses its existing project save path for local updates.

**Tech Stack:** Tauri, Rust, React, TypeScript, bundled Node and DeepSeek Harness, official Lark CLI.

## Global Constraints

- Bundle dependencies at fixed versions and retain the model weight exclusion.
- Preserve originals, validate target IDs before dispatch, and reconcile uncertain writes before retries.
- Gate automatic overwrites of existing remote content on verified conditional updates.

## Runtime and provider

- [x] Execute typed jobs through the isolated DSH tool runtime and return verified CLI results over a private result file. Verify response bounds, allowed tools and the pinned native binary and CLI command schemas without account access.
- [x] Implement the Feishu adapter against `runFeishu(request, call)` with validated tool targets, recoverable create IDs, complete pagination, and round-trip checks. Stage the pinned official native executable for both macOS architectures.

## Native and desktop integration

- [x] Wire native commands for private configuration, authorization and scoped task execution. Return sanitized connection data from `cloud_notes_get_settings`.
- [x] Add settings and note flows. Persist bindings and pending operations, archive the selected transcript on enable, and enqueue new saved completions. Compare changes against the verified baseline and route cloud changes through the local save lane.
- [x] Run the focused Vitest, TypeScript, Rust, runtime and Apple Silicon app build checks. Verify the test bundle signature and scan it for model weights.
- [ ] Authorize a test Feishu account and verify refresh across restarts, private Wiki creation, title propagation, and concurrent updates on the real service. Until conditional writes are verified, existing remote updates require a reviewed comparison.
