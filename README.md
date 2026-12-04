# CortexHands — 异构多 Agent 编排与代码审核 MCP 网关

> **让顶级 AI 模型（Google Antigravity / Claude Code / Codex / Cursor）专注架构规划与 Code Review，自动把写代码、修 Bug、跑单测派给便宜/免费的本地或 API 执行器（WorkBuddy / CodeBuddy / DeepSeek / 本地 Ollama / OpenCode / Aider）—— 全程在独立 Git Worktree 沙箱中执行，实测压缩 92.5% 审核上下文、省下 70%~85% 顶配模型额度！**

[![CI](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml/badge.svg)](https://github.com/DuskstarXiao/cortex-hands/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/DuskstarXiao/cortex-hands?color=0ea5e9)](https://github.com/DuskstarXiao/cortex-hands/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js)](https://nodejs.org/)
[![Protocol](https://img.shields.io/badge/MCP-Stdio%20%2B%20MCP%20App-6366f1)](https://modelcontextprotocol.io/)

**简体中文** | [English](./README.en.md) | [架构设计 & 面试原理解析](./docs/ARCHITECTURE.md) | [WorkBuddy Windows/macOS 配置指南](./docs/WORKBUDDY_SETUP.md) | [社区发帖指南](./docs/LAUNCH_POSTS.md)

---

## 真机实拍效果（Antigravity + WorkBuddy 免费模型 `hy4flash-free` 实测）

> 下图为本机真实跑通的 2 轮闭环（Antigravity 规划派单 → WorkBuddy 免费模型 `$0.0000` 在独立 Worktree 编码并跑通单测 → Antigravity 审 Diff 挑出边界 Bug 打回 `--resume` 返工 → 16/16 单测通过后 Squash 合并并自动清理 Worktree）：

![CortexHands Control Plane Overview](./docs/assets/dashboard-overview.png)

![CortexHands Round-by-Round Diff & Gate Review](./docs/assets/dashboard-diff.png)

---

## 为什么选 CortexHands？（痛点对比）

日常用 AI 编程助手（Antigravity、Claude Code、Cursor、Codex）写项目，最纠结的就是**“贵模型额度舍不得烧，便宜模型直接改代码又不放心”**：

| 维度 | 只用高配主脑单干 | 普通 CLI 转发 / 胶水 MCP | **CortexHands (`v0.3.0`)** |
| :--- | :--- | :--- | :--- |
| **顶配模型额度消耗** | 极高（大量消耗在扫文件和试错） | 仍高（几万字执行日志全倒回主脑） | **压缩 92%+ 上下文，只审精简 Review Packet** |
| **防便宜模型改炸代码** | — | 直接改主工作区，极易污染代码 | **独立 `git worktree` 沙箱隔离 + 冲突自动回滚 + 自动 `stash` 保护** |
| **防止越界乱改敏感文件** | 依赖 Prompt 提醒 | 无拦截 | **Scope Guard 强校验 `allowedPaths`，默认拦死 `.env` / `*.key` / `*.pem`** |
| **高危 Shell 命令防护** | 依赖模型自觉 | 无拦截 | **内置 Command Guard 拦死 `rm -rf /`、`git push --force`、`curl \| sh`** |
| **不合格返工体验** | 手动重新描述 | 重开会话丢上下文 | **`--resume` 复用原会话定向返工 + `maxRounds` 熔断防死循环** |
| **多模块并行加速** | 串行慢 | 互相覆盖文件冲突 | **`dispatch_batch` 多 Worktree 并行调度 + 范围重叠预警** |
| **可视化与生态集成** | 纯文字 | 无界面 | **Antigravity 原生 MCP App（对话内审核卡片 + 侧栏控制面）+ 本地暗黑 Dashboard** |

---

## 核心架构与工作流

```mermaid
flowchart TD
    A["顶配大脑 (Antigravity / Claude Code / Codex / Cursor)\n需求拆解 · 制定验收标准 · 限定 allowedPaths"] -->|"dispatch_task / dispatch_batch"| B["CortexHands MCP 编排网关"]
    B -->|"自动拉取独立分支与工作树"| C["Git Worktree 沙箱 (零污染主分支)"]
    C -->|"stream-json 无头执行 / 路径防逃逸工具循环"| D["便宜/免费执行手脚\nWorkBuddy · CodeBuddy · DeepSeek · Ollama · OpenCode"]
    D --> E["Scope Guard 越界守卫 + Auto Gate 自动单测 + 日志压缩"]
    E -->|"精简 Review Packet (压缩率 90%+)"| F["主脑审核 Diff (支持 Antigravity 原生 MCP App 交互卡片)"]
    F -->|"不合格: request_rework"| G{"达到 maxRounds 熔断上限?"}
    G -->|"否: --resume 复用原会话返工"| D
    G -->|"是: 熔断交还控制权"| H["主脑接管或 abort_task 安全销毁"]
    F -->|"通过: approve_and_merge"| I["Squash / Merge / Patch 交付 (支持 autoStash) + 清理 Worktree"]
```

---

## 核心亮点一览（`v0.3.0`）

1. **Antigravity 原生 MCP App 交互界面**：基于官方 `@modelcontextprotocol/ext-apps` 单文件内联打包，审核时直接在对话内渲染带红绿门禁状态、彩色 Diff、以及一键 **Approve & Merge / Request Rework / Abort** 按钮的交互卡片，并注册到 Antigravity 右侧边栏「+」菜单与左侧全局导航（`open_control_plane`）。
2. **Git Worktree 沙箱 + 并行批处理（`dispatch_batch`）**：单任务或多任务并发（1~5 个独立子模块同时写）均在 `.cortex-hands/worktrees/<taskId>` 中隔离运行；自动写入 `.git/info/exclude` 不污染仓库 `.gitignore`；支持 `autoStash` 安全保护主分支未提交改动。
3. **精准无注水的 Telemetry 省额度统计**：自动区分 **非缓存新增 Token** 与 **Prompt Cache 复用 Token**，并对 `--resume` 续接会话的累计上报值做**逐轮差分去重**，如实呈现上下文压缩率、一次通过率、各 Worker 真实模型与花费（例如实测 `hy4flash-free` 花费 `$0.0000`）。
4. **Windows & macOS 开箱适配 WorkBuddy / CodeBuddy**：
   - 自动优先发现官方完整版 `@tencent-ai/codebuddy-code`（自动解包 Windows `.cmd` 垫片直连 Node 入口，规避 `cmd.exe` 转义坑）；
   - 自动兜底发现 Windows 注册表 / 非 C 盘安装路径与 macOS `.app` 中的 WorkBuddy 5.11.3 `codebuddy-lite-wb.mjs`；
   - 终止任务时在 Windows 下执行 `taskkill /PID /T /F` 整棵进程树清理，杜绝僵尸进程锁死目录。
5. **不绑死任何厂商的可插拔执行器**：
   - `workbuddy`：腾讯 WorkBuddy / CodeBuddy 官方 CLI（免费/便宜额度首选）；
   - `openai-api`：内置零依赖沙箱化编码 Agent，直连 **DeepSeek / 本地 Ollama / 硅基流动 / OpenRouter / Kimi / 智谱**（带工作树路径防逃逸与高危命令拦截）；
   - `generic-cli`：一键接管 **OpenCode / Aider / 任意本地 CLI**；
   - `mock`：零成本自动化 CI 测试与 3 秒演示。
6. **自动门禁探测 + 仓库级规范 `.cortex-hands.json`**：自动识别 Node / Go / Rust / Python 仓库的 `typecheck`、`lint`、`test` 命令。

---

## 1 分钟快速上手

### 1. 零额度 3 秒跑通端到端 Demo + 打开暗黑 Dashboard

不需要配置任何 Key，直接体验“第 1 轮越界改 `.env` + 单测失败被双拦截 → 第 2 轮同会话返工修复 → Squash 合并 → 省额度统计报表”：

```bash
git clone https://github.com/DuskstarXiao/cortex-hands.git
cd cortex-hands
npm install && npm run build
node dist/index.js demo --persist
node dist/index.js dashboard
```

浏览器打开 `http://127.0.0.1:3847` 即可查看实时控制面板。

### 2. 环境体检与 WorkBuddy / CodeBuddy 登录

```bash
node dist/index.js doctor
```

如果你使用腾讯 WorkBuddy / CodeBuddy 作为免费执行器，安装官方完整版 CLI 并完成一次浏览器登录（与 WorkBuddy 共用同一腾讯云账号与额度）：

```bash
npm install -g @tencent-ai/codebuddy-code
codebuddy
# 选择站点完成浏览器扫码/登录一次，之后输入 /exit 退出即可
```

### 3. 一键接入 Antigravity（推荐）或其他 AI IDE

```bash
# 一键安装 Antigravity 原生插件（含 MCP Server + 原生 MCP App + 工作流 Skill + 规则）
node dist/index.js init --target antigravity

# 其他主流 MCP 客户端（输出即拷即用配置）
node dist/index.js init --target claude   # Claude Code
node dist/index.js init --target cursor   # Cursor
node dist/index.js init --target codex    # OpenAI Codex CLI
```

装好后在 Antigravity 新开对话，直接说：

> “先帮我定好方案和验收标准，然后用 CortexHands 派给 WorkBuddy 在隔离分支写代码并跑测试，你审完 Diff 没问题再合并。”

### 4. 可选：接入 DeepSeek / 本地 Ollama / OpenRouter（不装 WorkBuddy 也能用）

```bash
export CORTEX_HANDS_OPENAI_BASE_URL="https://api.deepseek.com/v1"   # 或 http://127.0.0.1:11434/v1
export CORTEX_HANDS_OPENAI_MODEL="deepseek-chat"                    # 或 qwen2.5-coder:14b
export CORTEX_HANDS_OPENAI_API_KEY="sk-..."                         # 本地 Ollama 可留空
```

也可以在你的项目根目录放一个 `.cortex-hands.json` 固化团队默认护栏：

```json
{
  "defaultWorker": "workbuddy",
  "maxRounds": 3,
  "autoDetectGates": true,
  "allowedPaths": ["src/**", "tests/**"],
  "mergeStrategy": "squash"
}
```

---

## MCP 工具与原生入口一览

| 工具名 | 角色 | 核心作用 |
| :--- | :--- | :--- |
| `dispatch_task` | Planner | 创建独立 Git Worktree，下发执行契约与自动门禁，返回精简审核包（附带内联交互卡片） |
| `dispatch_batch` | Planner | 并行派发 1~5 个互不冲突的子模块到各自独立 Worktree，自动预警范围重叠 |
| `get_task_status` | Planner | 查询异步任务的实时状态、轮次进度与最近关键事件 |
| `get_review_packet` | Reviewer | 获取压缩后的审核包（越界检查、测试摘要、Diff 统计与截断可控 Diff + 交互卡片） |
| `request_rework` | Reviewer | 带精准评审意见打回原 Worktree 与原 Worker 会话（`--resume`），受 `maxRounds` 熔断保护 |
| `approve_and_merge` | Reviewer | 门禁未通过默认阻断合入；支持 `squash` / `merge` / `patch-only` 及主分支 `autoStash` 保护 |
| `abort_task` | Reviewer | 整树终止 Worker 进程并彻底清理临时 Worktree 与分支，不留垃圾文件 |
| `list_tasks` | Utility | 列出近期任务与当前可用 Worker 状态 |
| `get_telemetry_report` | Analytics | 输出缓存去重、续接去重后的真实省额度与质量门禁战报 |
| `open_control_plane` | MCP App | 在 Antigravity 侧栏「+」菜单或左侧全局导航打开交互式 Control Plane 面板 |

---

## 常见问题与高频适用场景（FAQ）

- **Q：Antigravity 额度不够用，怎么搭配 WorkBuddy / DeepSeek 省 Token？**
  A：让 Antigravity 只做需求拆解、验收标准定义和最后的精简 Diff 审核；把反复改代码、跑测试、修报错交给 WorkBuddy（如免费模型 `hy4flash-free`）或 DeepSeek / 本地 Ollama。因为 CortexHands 先在本地跑完门禁并压缩 90%+ 原始日志，Antigravity 每轮只需读取极短的 Review Packet。
- **Q：Windows 上用 WorkBuddy 5.11.3 报 `Cannot find module '../dist/codebuddy'` 或交互登录闪退怎么办？**
  A：WorkBuddy 5.11.3 桌面端改用了无 TUI 的 `codebuddy-lite-wb.mjs`。CortexHands 已内置自动检测和 `CODEBUDDY_FORCE_LITE_WB_BUNDLE=1` 兼容；如需无头命令行首次登录，装一次官方 `npm install -g @tencent-ai/codebuddy-code` 运行 `codebuddy` 登录即可，详见 [WORKBUDDY_SETUP.md](./docs/WORKBUDDY_SETUP.md)。
- **Q：这个项目支持 Claude Code、Cursor、Codex、OpenCode、Aider 吗？**
  A：全部支持！CortexHands 是标准 `stdio` MCP Server，上层主脑支持 Antigravity / Claude Code / Cursor / Codex，下层执行手脚支持 WorkBuddy / CodeBuddy / DeepSeek / Ollama / SiliconFlow / OpenRouter / OpenCode / Aider。
- **Q：为什么没有做“自动刷号 / 自动领积分 / 逆向接口”？**
  A：为了保护开发者账号安全与开源合规，本项目严格只调用官方已安装的本地 CLI、用户自备标准 API 与开放协议（MCP / Git），绝不包含任何逆向私有接口、提取 Cookie、自动签到或绕过限流的代码。

---

## 本地开发与验证

```bash
npm run typecheck   # 自动编译 MCP App 并执行严格 TypeScript 类型检查
npm run build       # 构建单文件 MCP App + ESM CLI (dist/index.js)
npm test            # 6 个测试套件 / 21 个单元、真 Git Worktree、Dashboard 与 MCP 协议集成测试
```

## 开源协议

[MIT License](./LICENSE)
