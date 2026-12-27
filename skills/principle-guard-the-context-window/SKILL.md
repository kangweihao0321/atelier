---
name: principle-guard-the-context-window
description: "Apply when context is filling up: large outputs, long files, repeated reads, fan-out planning. Route bulk to subagents; keep summaries in the main thread, not raw payloads."
disable-model-invocation: true
---

> Skill Shelf: On Codex, Claude Code or Antigravity, first read [the client adapter](../../adapters/pstack.md) relative to this real file (resolve directory links). In a shared installation that file is ~/.skill-shelf/adapters/pstack.md. Apply its tool, path and permission mappings to the upstream instructions below.

# Guard the Context Window

**Why:** Context overflow degrades reasoning quality, creates compression artifacts, and halts progress.

**Pattern:**
- **Size phases and cap scope.** Limit files per phase, set turn budgets, account for mechanism costs.
