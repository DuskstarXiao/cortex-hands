# CortexHands 社区发布素材包（V2EX / Linux.do / 掘金 / 小红书 / X）

发帖前建议配两张真图（涨 Star 效果翻倍）：
1. 运行 `node dist/index.js demo --persist` 的终端输出截图（红字拦截 `.env` 越界 + 单测失败 → 第 2 轮返工修复 → 上下文压缩 93.8%）。
2. 运行 `node dist/index.js dashboard` 打开 `http://127.0.0.1:3847` 的暗黑模式 Dashboard + 彩色 Diff 截图。

---

## 1. V2EX（节点：分享创造）

**标题**：做了一个异构多 Agent 编排 MCP（CortexHands）：让 Antigravity / Claude 当大脑规划审核，让 WorkBuddy / DeepSeek / Ollama 在 Git Worktree 里干脏活

**正文**：
平时写代码一直有个纠结：Antigravity / Claude / Codex 的顶级模型额度太金贵，拿来扫仓库、改样板代码、反复修单测太心疼；但直接让便宜/免费的 WorkBuddy 或本地 Ollama 上主分支改代码，又经常改歪甚至顺手改坏别的文件。

所以做了一个开源的异构多 Agent 编排与质量门禁网关 **CortexHands**（TypeScript + 标准 MCP + 原生 Antigravity Plugin）：

核心不是简单的 CLI 转发壳子，重点解决了几个实际踩坑：
1. **Git Worktree 沙箱隔离 + 并行调度**：每个任务拉独立 worktree，还支持 `dispatch_batch` 把多个子模块同时派给不同 worktree 并行写；合入前零污染主分支，冲突自动回滚。
2. **Scope Guard 越界守卫 + 自动测试门禁**：支持 `allowedPaths` 白名单（默认拦截 `.env` / `*.key`），先在本地跑完单测/类型检查、剥离 ANSI 噪声，只把精简后的 **Review Packet（Diff + 失败摘要）** 交回给主脑审核，实测能把回传上下文压掉 90%+，这才是真省主脑额度。
3. **同会话定向返工 + 熔断保护**：主脑审完不满意调用 `request_rework`，底层带 `--resume <sessionId>` 在原 worktree 定向返工；超过 `maxRounds` 自动熔断防死循环。
4. **Windows / macOS 深度适配 WorkBuddy 5.11.3**：顺手修掉了 5.11.3 新版 `codebuddy-lite-wb.mjs` 入口变更与 Windows 僵尸进程锁目录的问题；也内置了不依赖 WorkBuddy 的 `openai-api` 沙箱编码 Worker（接 DeepSeek / 本地 Ollama 直接可用）。
5. **自带零依赖本地 Dashboard**：`node dist/index.js dashboard` 直接看任务状态机、越界告警、彩色 Diff 和省额度战报。

项目里内置了一个零额度的 `demo` 命令，不需要配置任何 Key，3 秒就能跑完「第 1 轮越界改 `.env` + 单测失败被拦截 → 第 2 轮返工修复 → Squash 合并」全流程：

GitHub: https://github.com/DuskstarXiao/cortex-hands

大三在读做的一个小开源，三平台 CI 全绿，欢迎 V 友试用、提 Issue 或 Star 支持！

---

## 2. Linux.do（板块：开发调优 / AI 专区）

**标题**：【开源】省下 80% 顶配额度！CortexHands：Antigravity / Claude 做架构师+审核，WorkBuddy 5.11.3 / DeepSeek 在 Git Worktree 沙箱里执行

**正文**：
看到大家都在讨论怎么把贵模型额度省下来、把便宜的 WorkBuddy / DeepSeek / Ollama 用在刀刃上，我自己撸了一套 **Planner-Executor-Reviewer MCP 网关**：

- 仓库地址：https://github.com/DuskstarXiao/cortex-hands
- 特色：
  - **开箱适配 Windows WorkBuddy 5.11.3**（自动查注册表找非 C 盘安装路径 + 自动注入 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1` 与 `.workbuddy` 配置目录 + `taskkill /T /F` 防僵尸锁目录）
  - **支持 Antigravity 一键安装 Plugin**（`node dist/index.js init --target antigravity`，自带 MCP + `SKILL.md` 工作流规范，不用每次手打长 Prompt）
  - **支持纯 API 模式**：不装 WorkBuddy 也能直连 DeepSeek / 硅基流动 / 本地 Ollama（内置路径防逃逸工具循环 + 会话持久化）
  - **严格合规**：只调官方 CLI 与标准协议，不含任何逆向/偷 Cookie/刷号逻辑。

欢迎大佬们拍砖提 PR，如果觉得思路有用欢迎点个 Star！

---

## 3. 掘金 / 知乎（技术复盘长文大纲）

**标题**：我用 TypeScript 写了一个异构多 Agent 编排 MCP：如何让顶级 AI 审代码、便宜 AI 写代码，还能不把项目改炸？

**结构建议**：
1. 痛点分析：为什么简单的“CLI 套 MCP 壳”根本省不了主脑 Token？（引出日志噪声和返工污染主分支问题）
2. 核心设计拆解（直接贴 `README.md` 里的 Mermaid 架构图）：
   - `git worktree` + `.git/info/exclude` 零污染隔离
   - Scope Guard + Auto Gate 信息压缩（展示 93.8% 压缩率）
   - `--resume` 同会话返工 + `maxRounds` 熔断器
   - Windows 进程树治理与 WorkBuddy 5.11.3 新版踩坑实录
3. 本地 Dashboard 截图与 3 秒零成本 Demo 体验命令
4. 仓库链接与欢迎交流

---

## 4. 小红书（图文短帖）

**标题**：大三学生手搓开源工具🔥 帮 Antigravity 省下 80% 额度！

**正文**：
有没有人和我一样，顶级 AI 额度舍不得用，但让便宜 AI 直接改代码又怕它把项目改崩😭

所以我做了一个开源 MCP 工具 **CortexHands**（大脑动脑审核 · 手脚隔离干活）：
✅ 让 Antigravity / Claude 只负责出方案 + 审代码
✅ 写代码和修报错全部派给 WorkBuddy / DeepSeek / 本地 Ollama
✅ 自动开 Git Worktree 沙箱隔离，改崩了一键销毁，主分支毫发无损！
✅ 改完自动跑单测 + 拦死越界改 `.env` 等敏感文件，不通过直接打回原会话返工！
✅ 自带本地暗黑模式可视化面板，直接看省了多少 Token 和彩色 Diff！

GitHub 搜 `DuskstarXiao/cortex-hands` 就能看到，全免费开源 MIT 协议，支持零额度 3 秒跑 Demo～ 求各位大佬点个免费的小星星⭐

#AI编程 #开源项目 #GitHub #Antigravity #WorkBuddy #MCP #计算机专业

---

## 5. X / Twitter (English Launch Tweet)

**Text**:
Built **CortexHands** — an open-source MCP orchestrator so frontier models (Antigravity / Claude Code / Codex) only spend tokens on **planning & code review**, while cheap workers (WorkBuddy / DeepSeek / local Ollama / OpenCode) do the hands-on coding.

Key guardrails built in:
- Isolated `git worktree` sandboxes (+ parallel batch dispatch!)
- Scope Guard (`allowedPaths` + `.env`/`*.key` protection)
- Auto-detected test gates & 90%+ context-compressed Review Packets
- Same-session rework (`--resume`) with circuit breaker
- Zero-dependency local live Dashboard

Try the zero-cost demo in 3 seconds:
https://github.com/DuskstarXiao/cortex-hands

#MCP #AIAgents #OpenSource #DevTools
