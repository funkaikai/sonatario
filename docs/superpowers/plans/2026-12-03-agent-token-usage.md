# Agent Token Usage Implementation Plan

> **For agentic workers:** Use subagent-driven development or an executing-plans workflow. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show the latest and cumulative token usage from Sonatario calls, per Agent.

**Architecture:** Reuse upstream protocol mappings, collect measurements through the existing native Agent adapters, write a bounded local aggregate, and display a provider-aware summary in the AI settings.

**Tech Stack:** Rust, Tauri, TypeScript, React, Vitest.

## Tasks

- [x] Pin and attribute CC Switch, DSH, Gemini CLI, and OpenCode source excerpts. Verify per-Agent usage normalization, including cached input and reasoning subsets.
- [x] Attach usage collection to Sonatario’s existing execution paths and test session boundaries. Store a bounded atomic ledger and emit usage updates.
- [x] Add latest and cumulative usage to Agent cards. Verify switching, missing values, and refresh ordering.
- [x] Run frontend and native regressions and build and verify the local macOS app package, including third-party notices.

Validated with 1,583 frontend tests, 65 Rust Agent tests, and strict signature verification of the macOS bundle. Provider response fixtures cover usage parsing. Live account calls were not part of this validation.
