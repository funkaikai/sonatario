# Note Library Implementation Plan

> **For agentic workers:** Execute the modules in parallel with disjoint file ownership; integrate and review in this session.

**Goal:** Make persistent, editable notes the main result of Sonatario while preserving source evidence.

**Architecture:** Optional note field in existing project records; queue project-operation lane serializes writes. Reuse original source, grouping and history; a central library replaces the main pane, not an extra column.

**Tech Stack:** Existing React/TypeScript/Tauri, Markdown preview, plugin filesystem, Vitest. No new dependencies.

## Global Constraints

- Existing user data and unrelated working changes must remain intact.
- Local-only note storage; no new cloud calls, no automatic publication or paid tests.
- Max 700 lines per modified/new source file.
- Existing reading marks and source segments remain independent of saved note text.

## Contracts

`~/lib/notes.ts` exports `NoteDocument`, `parseNote(value)`, `noteText(job)`, `createNote(job, text, tags, now?)`, `collectAnswer(note, question, answer)`.

NoteDocument: `{ version: 1; text: string; tags: string[]; createdAt: string; updatedAt: string; collectedAnswers: string[] }`.

`Job.note?: NoteDocument`, `TranscriptRecord.note?: NoteDocument`, `TranscribeQueue.setJobNote(id, note): Promise<boolean>`. Existing data without note renders current valid reading draft or original source.

`NotebookProvider` exports `useNotebook()` with `{ open, show(), close(), select(entry): Promise<void> }`; entry opens through existing queue hydrate and project audio resolution. Provider wraps Shell inside SessionProvider. Notebook view calls it to close on selection; event `sonatario:open-note` switches selected document to note tab.

## Task 1 — Data and writes

- [x] Implement notes.ts parser, size/label bounds, fallback and answer identity/dedup with meaningful tests.
- [x] Add optional note to record/job, parse on read, retain on updates/hydrate.
- [x] Add queue setJobNote using existing serialized save lane and failure return.
- [x] Test old records, edit preservation, rename/write ordering and failures.

## Task 2 — Library and navigation

- [x] Implement NotebookProvider and notebook-library.tsx using existing list/read/group data.
- [x] Search title, text and tags; group/tag filters; created/updated sorting; bounded incremental loading with stale response guards.
- [x] Add sidebar entry and notebook-aware main layout without a fourth column.
- [x] Test list filters, source fallback, open and failure handling.

## Task 3 — Note editor and AI collection

- [x] Implement note-view.tsx for preview/edit, save/cancel, tags, copy and Markdown export.
- [x] Add completed-answer collection action; dedup and visible save/failure state.
- [x] Integrate note tab/default in session and toolbar; keep original views available.
- [x] Test editing, failure draft retention, no source mutation, empty notes and answer collection.

## Task 4 — Integration and delivery

- [x] Review source boundaries and concurrency/persistence paths.
- [x] Run focused Vitest, TypeScript, ESLint and production frontend build.
- [x] Build macOS app and verify local signing; record untested live/paid paths.

## Verification results

- 16 focused Vitest files / 220 tests passed, including old-record compatibility, source/note independence, serialized saves, failed-write retries, answer deduplication, navigation and existing reader/chat regressions.
- Whole-project `tsc --noEmit`, focused ESLint and scoped `git diff --check` passed.
- Production frontend build passed through the Tauri build hook; the existing Vite chunk-size warning remains.
- macOS app build succeeded: `target/release/bundle/macos/Sonatario.app`. The app and its three bundled helper executables were signed locally with the existing entitlements; `codesign --verify --deep --strict` passed. No installation or replacement of the user's installed app was performed.
- Browser smoke used the dev mock filesystem only: opened an old record from the library, edited/saved Markdown and tags, found the new text by search, reopened it and checked the unchanged original transcript. Fixed wrapping at narrow widths. No cloud API calls or performance/load tests.

## First version usage

- Open **笔记库** in the sidebar to search title/body/tags and filter by existing group or tag. Existing records appear without a migration.
- Open a result's **笔记** tab, choose **编辑笔记**, edit Markdown/tags and save. **原始转录 / 阅读稿 / 图文笔记** remain separate source views. Copy/export actions in the note header use the personal note text.
- Completed document-chat answers expose **收录到笔记**. Saving or cancelling a pending personal edit is required before collecting an answer; identical question/answer pairs are appended once.
- Saved notes live in the existing local project JSON. Unsaved editor drafts survive tab/project switches in the current session; failed disk writes show retry state and window closing uses the existing unsaved-work confirmation. Closing through other force-quit paths is not a recovery mechanism.
- **新增笔记** currently opens audio/video intake. This version does not add standalone blank notes, rich-text editing, or new publishing/cloud behavior.
