# CortexHands 架构设计文档 & 面试原理解析 (ADR + Interview Guide)

这份文档记录了 CortexHands 每一个关键技术决策的“为什么”，既帮助开源贡献者快速理解代码，也作为你向面试官讲解本项目的核心参考。

---

## 1. 核心架构决策记录 (ADR)

### ADR-01：为什么用 `git worktree` 隔离，而不是直接切分支或在主目录改？
- **痛点**：直接在主工作区让便宜模型写代码有两个致命问题：（1）一旦模型改乱或产生大量未追踪文件，很容易和用户未提交的本地代码混在一起，极难回滚；（2）无法支持多个 Worker 并行修改不同模块。
- **方案**：`src/git/worktree.ts` 为每个任务创建独立分支 `cortex-hands/<taskId>` 和独立目录 `.cortex-hands/worktrees/<taskId>`，并把 `.cortex-hands/` 自动写入 `.git/info/exclude`（而不是去改用户仓库里受版本控制的 `.gitignore`）。
- **收益**：主工作区在 `approve_and_merge` 前零污染；合并冲突时自动 `git reset --hard HEAD` / `git merge --abort` 恢复主分支；放弃任务只需删工作树和分支，天然支持多任务并行。

### ADR-02：为什么说“压缩审核包 (Review Packet)”才是省额度的关键？
- **痛点**：很多简单的桥接工具把子 Agent 的全部终端日志直接返回给主脑，一次执行动辄 2 万~5 万字符，主脑光是读日志就花掉了大量 Token。
- **方案**：`src/gate/runner.ts` + `src/git/worktree.ts` 在本地完成两级压缩：
  1. 先自动运行 `Scope Guard`（文件路径白名单 + 敏感文件黑名单）和 `gateCommands`（单测/类型检查），用 `compressCommandOutput()` 剥离 ANSI 转义码，只保留报错头尾关键栈信息；
  2. 只提取相对 `baseCommit` 的精简 `git diff`（带 `maxDiffLines` 截断上限和二进制文件跳过）。
- **收益**：主脑只需消费极小体积的结构化审核包就能做出“通过 / 打回”决策，大幅降低主脑上下文成本。

### ADR-03：为什么采用 `WorkerAdapter` 接口抽象，而不写死 WorkBuddy？
- **方案**：`src/adapters/types.ts` 定义统一契约（`detect()` + `execute()`），配合 `AdapterRegistry` 管理 `WorkBuddyAdapter`、`GenericCliAdapter` 与 `MockWorkerAdapter`。
- **收益**：
  1. **解耦供应商**：即使某个具体客户端 CLI 改版或不再免费，系统核心状态机、Worktree、门禁和统计引擎零改动即可切换到 OpenCode / Aider / 其他模型；
  2. **可测试性**：`MockWorkerAdapter` 让整套状态机、真实 Git Worktree 合并、Scope Guard 和 MCP JSON-RPC 协议能在 GitHub Actions（Windows/macOS/Ubuntu）上零成本跑全量集成测试。

### ADR-04：Windows 跨平台进程树治理与 MCP `stdio` 协议洁净性
- **坑点 1（MCP 协议损坏）**：MCP `stdio` 传输把 `stdout` 专用于 JSON-RPC 帧传输；任何一句 `console.log()` 都会导致客户端解析 JSON 失败断连。
  - **解法**：`src/utils/logger.ts` 严格只写 `stderr` 和本地 JSONL 文件。
- **坑点 2（Windows 僵尸进程锁目录）**：在 Windows 上，Node 的 `child.kill()` 常常杀不掉子进程拉起的孙进程（如测试脚本或子 Shell），导致 Worktree 文件句柄被占用、`git worktree remove` 报 `EPERM` / `EBUSY`。
  - **解法**：`src/process/kill-tree.ts` 在 Windows 下调用 `taskkill /PID <pid> /T /F` 整树终止，并在 `ActiveProcessRegistry` 中注册 `SIGINT`/`SIGTERM` 钩子；`WorktreeManager.removeWorktree` 增加了渐进退避重试清理。
- **坑点 3（WorkBuddy 5.11.3 入口变更）**：新版 WorkBuddy 桌面端内置 CLI 移除了旧的 `dist/codebuddy`，改为 `dist/codebuddy-lite-wb.mjs`。
  - **解法**：`src/adapters/workbuddy-discovery.ts` 自动检查目录结构，发现仅存在 `codebuddy-lite-wb.mjs` 时自动注入 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1`，并自动通过 Windows 注册表发现非默认盘符安装路径。

### ADR-05：熔断机制（Circuit Breaker）与原子持久化
- **熔断器**：便宜模型在面对超出能力上限的复杂 Bug 时可能陷入“修 A 坏 B”的死循环。`Orchestrator.requestRework()` 强制校验 `currentRound >= maxRounds`，触顶即置位 `circuitBreakerTriggered = true` 并停止自动重试，把控制权交还主脑或人工。
- **原子持久化**：`src/core/store.ts` 采用“先写 `.tmp` 临时文件再 `fs.renameSync` 覆盖”的原子落盘方式，防止进程异常退出时写出一半损坏的 JSON 任务文件，同时把所有状态变更追加到 `events.jsonl` 审计日志。

---

## 2. 面试官高频追问 & 参考答题思路（大三实习/秋招必备）

### Q1：你这个项目和普通“调一下命令行脚本”有什么本质区别？
- **答**：脚本只解决“能调通”，而多 Agent 真正落地有 4 个工程难点：（1）**隔离性**（用 `git worktree` + `.git/info/exclude` 防止改炸主分支和并行写冲突）；（2）**质量门禁与信息压缩**（Scope Guard + 自动单测 + 截断 Diff，避免主脑被海量噪声日志撑爆上下文）；（3）**状态机与可靠性**（任务生命周期持久化、`--resume` 会话延续返工、`maxRounds` 熔断、冲突自动回滚）；（4）**跨平台进程治理**（Windows 进程树终止、MCP `stdout` 通道保护、多平台自动发现与三平台 CI）。

### Q2：如果主分支在你派单期间又有了新提交，合并冲突了怎么办？
- **答**：在 `WorktreeManager.mergeWorktree` 中做了两道防线：第一，合入前先检查主工作区是否有未提交改动，有则拒绝覆盖并建议使用 `patch-only` 导出补丁文件；第二，执行 `git merge --squash` 或 `--no-ff` 失败时，立即触发 `git reset --hard HEAD` / `git merge --abort` 将主分支干净回滚，同时保留 Worktree 分支和任务状态在 `AWAITING_REVIEW`，不会丢代码也不会把主分支弄脏。

### Q3：你说的“省了 XX% 额度”是怎么算的？会不会虚标？
- **答**：`src/telemetry/reporter.ts` 采用公开透明的保守估算公式：对比「下放给 Worker 的 Token 消耗（优先读 CLI `stream-json` 上报的真实 `input_tokens + output_tokens`，无上报时按原始日志字符数 `/4` 估算）」减去「主脑审核精简 Review Packet 消耗的 Token（`compressedPacketChars / 4`）」，同时单独披露**上下文压缩率**、**一次通过率**和**平均返工轮次**，绝不拍脑袋造假数据。

### Q4：为什么用 Node 20/24 + TypeScript 而不用 Python，且为什么零原生依赖？
- **答**：MCP 生态中用户最看重零门槛接入，`npx -y cortex-hands` 一行命令无需配 venv/pip；TypeScript + `zod` 保证了 MCP 工具入参强类型校验；状态存储用原生文件原子写 + JSONL（不引 `better-sqlite3` 等 C++ 原生插件），彻底消除了 Windows 用户安装时 `node-gyp` 编译失败的问题。

### Q5：如何对一个依赖外部付费大模型 CLI 的系统做自动化 CI 测试？
- **答**：通过依赖倒置（`WorkerAdapter` 接口 + `MockWorkerAdapter` 注入），在 `tests/orchestrator.test.ts` 和 `tests/mcp-server.test.ts` 中起真实临时 Git 仓库与 `InMemoryTransport` MCP 客户端，完整验证「越界拦截 → 测试失败阻断合并 → 同 `sessionId` 返工修复 → Squash 合并 → Worktree 清理 → Telemetry 统计」全链路，并通过 GitHub Actions 在 Ubuntu、Windows、macOS 三个系统上自动跑通。
