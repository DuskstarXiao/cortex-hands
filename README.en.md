# CortexHands — Heterogeneous Multi-Agent MCP Orchestrator

**Let frontier AI models (Google Antigravity / Claude Code / Codex / Cursor) focus on architecture planning & code review, while cheap or free coding agents (WorkBuddy / CodeBuddy / DeepSeek / local Ollama / OpenCode / Aider) execute safely inside isolated Git worktrees.**

[![CI](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml/badge.svg)](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/DuskstarXiao/cortex-hands?color=0ea5e9)](https://github.com/DuskstarXiao/cortex-hands/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js)](https://nodejs.org/)
[![Protocol](https://img.shields.io/badge/MCP-Stdio%20%2B%20MCP%20App-6366f1)](https://modelcontextprotocol.io/)

[简体中文](./README.md) | **English** | [Architecture & ADR](./docs/ARCHITECTURE.md) | [WorkBuddy Setup](./docs/WORKBUDDY_SETUP.md)

---

## Live Screenshots (Real Antigravity + WorkBuddy `hy4flash-free` `$0` Run)

![CortexHands Control Plane Overview](./docs/assets/dashboard-overview.png)

![CortexHands Round-by-Round Diff & Gate Review](./docs/assets/dashboard-diff.png)

---

## Key Capabilities (`v0.3.0`)

- **Native Antigravity MCP App**: Self-contained interactive UI (`@modelcontextprotocol/ext-apps`) rendering inline diff review cards (with one-click Approve/Rework/Abort) plus a side-pane & sidebar Control Plane (`open_control_plane`).
- **Git Worktree Sandbox & Parallel Batching (`dispatch_batch`)**: Run 1–5 disjoint subtasks concurrently in isolated worktrees with pre-flight scope-overlap warnings, conflict auto-rollback, and optional `autoStash` protection for dirty main branches.
- **Scope Guard + Command Guard + Auto-Detect Quality Gate**: Enforce `allowedPaths` globs, block `.env`/`*.key`/`*.pem` edits, block destructive shell commands (`rm -rf /`, `curl | sh`, `git push --force`), auto-detect Node/Go/Rust/Python checks, and compress noisy execution logs by 90%+ before handing a compact Review Packet back to the planner.
- **Same-Session Rework & Circuit Breaker**: `request_rework` resumes the existing worker session (`--resume <sessionId>`) in the same worktree, capped by `maxRounds`.
- **Honest Cache-Deduped & Resume-Deduped Telemetry**: Separates uncached worker tokens from prompt-cache hits and deduplicates cumulative `--resume` totals so reported savings stay strictly conservative.
- **Pluggable Execution Workers**:
  - `workbuddy`: Tencent WorkBuddy / CodeBuddy CLI (Windows & macOS auto-discovery + Windows npm `.cmd` shim unwrapping + `taskkill /T /F` process-tree cleanup).
  - `openai-api`: Zero-dependency sandboxed coding agent for **DeepSeek, local Ollama, SiliconFlow, OpenRouter** (with worktree path-traversal protection + session persistence).
  - `generic-cli`: Wrap **OpenCode, Aider**, or any local CLI agent.
  - `mock`: Deterministic offline worker for CI and zero-cost live demos.

---

## Quick Start (60 Seconds)

```bash
git clone https://github.com/DuskstarXiao/cortex-hands.git
cd cortex-hands
npm install && npm run build

# 1. Run zero-cost end-to-end demo & open live dashboard
node dist/index.js demo --persist
node dist/index.js dashboard

# 2. Check local environment & workers
node dist/index.js doctor

# 3. Install into Antigravity (or print MCP config for claude / cursor / codex)
node dist/index.js init --target antigravity
```

## Compliance & License

CortexHands strictly invokes official user-installed CLIs, user-supplied standard APIs, and open protocols (MCP / Git). It never reverse-engineers private endpoints, extracts browser cookies, or automates account check-ins. Licensed under [MIT](./LICENSE).
