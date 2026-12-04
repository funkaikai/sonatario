# Reading Draft Speaker Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Improve speaker labels in reading drafts using observable evidence from supported public videos.

**Architecture:** The native public metadata and search commands expose bounded evidence. A pure attribution function ties evidence to existing numbered groups. The reading draft stores a separate attribution result that the reader can display without changing text offsets.

**Tech Stack:** Tauri commands, Rust, TypeScript, React, Vitest.

## Constraints

- Automatic web search runs only for verified public Bilibili and YouTube sources with unresolved diarized speakers and DSH selected.
- Original transcript, manual names, and existing reader annotations stay intact.
- A name needs speaker-specific evidence. Metadata-only candidates stay unassigned.

## Tasks

- [x] Implement and test public video verification, metadata extraction, and bounded DSH search in the native speaker evidence module.
- [x] Implement and test attribution from explicit transcript evidence, including same-name ambiguity and metadata-only candidates.
- [x] Integrate attribution with proofreading, preserve legacy drafts through preview and apply, and validate persisted evidence.
- [x] Display attribution in the reader without changing annotation offsets. Verify targeted frontend and native tests, production build, and packaging where available.

Frontend and native tests passed. The macOS bundle passed ad hoc signature verification. An anonymous Bilibili search returned HTTP 412, exercising the visibility-check limitation. The DeepSeek search response path was verified with fixtures.
