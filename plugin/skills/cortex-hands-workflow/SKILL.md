---
name: cortex-hands-workflow
description: >-
  Structured Planner-Executor-Reviewer workflow using CortexHands MCP tools.
  Use when the user wants Antigravity to plan, delegate coding work to WorkBuddy
  (or another cheap CLI worker) inside an isolated Git worktree, review the compressed
  diff and automated gate results, request rework if needed, and cleanly merge.
---

# CortexHands Delegation & Review Workflow

When delegating implementation work to a cheap execution worker (such as WorkBuddy) via the `cortex-hands` MCP server, strictly follow this 4-step closed loop so frontier model tokens are conserved without sacrificing code quality.

## Step 1: Plan & Define Boundaries (Planner Role)

Before calling `dispatch_task`:
1. Inspect only the minimal files needed to understand the architecture.
2. Break the request into a **bounded, verifiable task** with:
   - Clear `title` and concise, unambiguous `prompt`.
   - Concrete `acceptanceCriteria` (what must be true to approve).
   - Tight `allowedPaths` globs (e.g. `["src/auth/**", "tests/auth/**"]`) to stop the worker from editing unrelated files.
   - Real `gateCommands` (e.g. `["npm run typecheck", "npm test"]`) so automated verification catches mistakes before you spend tokens reading diffs.

## Step 2: Dispatch to Isolated Worktree (Executor Role)

- For a single bounded feature, call `dispatch_task` with the target `repoPath` (pass explicit `gateCommands` or `autoDetectGates: true`).
- For 2–5 independent modules with disjoint `allowedPaths`, call `dispatch_batch` to execute them concurrently in separate Git worktrees (CortexHands automatically warns if any scopes overlap).
- Prefer synchronous execution (`async: false`) for tasks under 3 minutes, or `async: true` followed by `get_task_status` for heavier tasks.
- Do **not** manually edit files in the main workspace while a worker is executing the same task.

## Step 3: Review Compressed Packet & Gate (Reviewer Role)

Inspect the returned Review Packet (or call `get_review_packet`):
1. Check `Scope Guard`: if ANY scope violation exists, **reject immediately** via `request_rework` instructing the worker to revert out-of-scope edits.
2. Check `Gate Commands`: if any test/lint/typecheck failed, inspect the compressed error excerpt and call `request_rework` with exact fix guidance.
3. Audit `diffExcerpt` against every item in `acceptanceCriteria` (edge cases, security, error handling, code clarity).
4. If the worker fails repeatedly and triggers the **Circuit Breaker** (`maxRounds` reached), stop retrying—either call `abort_task` or take over manually.

## Step 4: Approve & Merge (or Clean Abort)

- Once both automated gates and your own code review pass, call `approve_and_merge` (default `mergeStrategy: "squash"`) with a clean commit message.
- If the task is no longer needed or fundamentally off-track, call `abort_task` so the temporary worktree and branch are cleaned up cleanly.
- Optionally call `get_telemetry_report` when the user asks how many tokens or rounds were saved.
