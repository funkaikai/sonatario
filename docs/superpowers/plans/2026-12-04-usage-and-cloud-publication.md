# Usage and Cloud Publication Implementation Plan

> For agentic workers, use subagent-driven development or execute these tasks in order within each component.

- [x] Persist stable article identities and attribute all article-scoped Agent requests without changing global totals.
- [x] Move usage from Settings to the sidebar workspace and add scoped usage to the article page.
- [x] Resolve cloud publication from saved illustrated notes and valid reading drafts, then integrate it with the existing sync journal and comparison flow.
- [x] Add guarded image publishing through bundled lark-cli and verify seed, replay, and remote edits.
- [x] Run targeted and full regressions, then build and verify the local macOS app.

Validation passed for 1,596 frontend, 429 Rust, and 38 bundled-runtime tests. The macOS bundle passed strict signature verification and contains the tested runtime scripts. Live Feishu writes were outside the verification run.
