# CortexHands（大脑动脑审核 · 手脚隔离干活）

**让顶级 AI 模型（Antigravity / Claude Code / Codex / Cursor）专注架构规划与代码审核，自动将编码与自测任务派发给便宜/免费的本地或 API 执行 Agent（WorkBuddy / DeepSeek / Ollama / OpenCode），全程在独立 Git Worktree 沙箱中执行并经自动化门禁把关，显著节省主脑高配额度。**

[![CI](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml/badge.svg)](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[English](./README.md) | [简体中文](./README.zh-CN.md) | [架构设计 & 面试原理解析](./docs/ARCHITECTURE.md) | [WorkBuddy 配置排错](./docs/WORKBUDDY_SETUP.md) | [社区发帖指南](./docs/LAUNCH_POSTS.md)

---

## 为什么做 CortexHands？

日常 AI 编程时有两个最真实的痛点：
1. **高配模型额度太贵/限流紧**：把 Antigravity / Claude / Codex 的宝贵额度花在写样板代码、反复修单测、扫仓库上非常心疼。
2. **便宜模型直接改代码不放心**：WorkBuddy、DeepSeek 或本地 Ollama 额度充裕，但让它直接在主分支动手，容易乱改无关文件、改坏现有逻辑；而把几万字执行日志直接扔回主脑审核，又白白烧掉了主脑 Token。

**CortexHands (`v0.2.0`)** 是一套完整的 **异构多 Agent 编排与质量门禁网关（Planner-Executor-Reviewer MCP Server + Antigravity Plugin + 本地可视化 Dashboard）**：

- **Git Worktree 沙箱隔离**：每个任务自动在 `.cortex-hands/worktrees/<taskId>` 拉出独立分支执行，审核合并前**零污染主工作区**，支持 `squash` / `merge` / `patch-only` 交付与一键安全回滚（`abort_task`）。
- **多 Worktree 并行调度（`dispatch_batch`）**：把互不冲突的子模块同时派给多个 Worker 并行开发，内置并发上限控制和合并重叠预警。
- **Scope Guard 越界守卫 + 自动门禁探测**：支持 `allowedPaths` 白名单与 `!排除规则`，默认拦死 `.env`、`*.key`、`*.pem`；支持自动识别 Node / Go / Rust / Python 项目的单测与类型检查命令，并向主脑递交**高度压缩的 Review Packet**。
- **同会话定向返工 + 熔断保护**：`request_rework` 自动通过 `--resume <sessionId>` 复用原会话与原 Worktree 定向修复；超过 `maxRounds` 自动熔断，杜绝死循环空转。
- **Windows / macOS 全平台深度适配 WorkBuddy 5.11.3**：自动通过 Windows 注册表/盘符发现本机 WorkBuddy，自动开启 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1` 与 `.workbuddy` 配置目录，并用 `taskkill /PID /T /F` 清理 Windows 进程树杜绝僵尸锁。
- **内置沙箱化 OpenAI 兼容编码 Worker（`openai-api`）**：无需外部 CLI，配好环境变量即可直接把 **DeepSeek / 本地 Ollama / 硅基流动 / OpenRouter** 当成手脚执行器，内置路径防逃逸检查与跨轮次会话记忆。
- **零依赖本地可视化监控面板**：一行 `node dist/index.js dashboard` 打开浏览器面板，实时看任务状态机、越界拦截告警、彩色 Diff 与省额度战报。

---

## 1 分钟快速体验

### 第一步：零额度跑通端到端 Demo + 打开可视化面板

```bash
git clone https://github.com/DuskstarXiao/cortex-hands.git
cd cortex-hands
npm install && npm run build
node dist/index.js demo --persist
node dist/index.js dashboard
```

### 第二步：一键体检本机环境

```bash
node dist/index.js doctor
```

如果本机 WorkBuddy 无头 CLI 提示需要登录，执行一次交互登录即可：

```bash
node dist/index.js login-workbuddy
# 在弹出的交互终端里输入 /login 完成登录，再输入 /exit 退出
```

### 第三步：一键安装到 Antigravity

```bash
node dist/index.js init --target antigravity
```

安装完成后新开 Antigravity 对话，直接说：

> “先帮我设计这个模块的方案，然后用 CortexHands 派给 WorkBuddy 在隔离分支实现并跑完测试，你审 Diff 没问题再合并。”

如需接入其他客户端，执行：

```bash
node dist/index.js init --target claude   # Claude Code
node dist/index.js init --target cursor   # Cursor
node dist/index.js init --target codex    # Codex CLI
```

---

## 9 个核心 MCP 工具一览

| 工具名 | 负责角色 | 核心职责 |
| :--- | :--- | :--- |
| `dispatch_task` | Planner | 创建独立 Git Worktree，注入执行契约，调度 Worker 并执行自动门禁 |
| `dispatch_batch` | Planner | 并发调度 1~5 个互不重叠的子任务到各自独立 Worktree，带范围重叠预警 |
| `get_task_status` | Planner | 轮询异步任务进度、轮次与最新关键事件 |
| `get_review_packet` | Reviewer | 获取压缩后的审核包（越界检查、测试摘要、Diff 统计与截断可控 Diff） |
| `request_rework` | Reviewer | 带精准评审意见打回同一 Worktree 与原 Worker 会话（`--resume`），受 `maxRounds` 熔断保护 |
| `approve_and_merge` | Reviewer | 门禁未通过默认阻断合入；通过后按 `squash` / `merge` / `patch-only` 合并并清理 Worktree |
| `abort_task` | Reviewer | 安全终止 Worker 进程树并清理临时 Worktree 与分支，不污染主分支 |
| `list_tasks` | Utility | 查看近期任务与可用 Worker 状态 |
| `get_telemetry_report` | Analytics | 输出一次通过率、平均返工轮次、上下文压缩率与估算省下的主脑 Token 报表 |

---

## 合规说明

本项目严格通过官方已安装的本地 CLI、用户自行配置的标准 API 与开放协议（MCP / Git）工作，**不包含任何**逆向私有接口、提取 Cookie、多号白嫖、自动签到或绕过限流的功能。

## 开源协议

[MIT License](./LICENSE)
