# Agent 舰队 (Agent Fleet)

**在 DSH（DeepSeek Harness）中统一编排本地与远程多机 Agent 舰队。**
*Unified multi-machine Agent Fleet control room for local/remote Herdr sessions, `agy` Swarm rendering, smooth xterm/SSH terminals, GitLens Diff, interactive tree navigation, and real-time telemetry inside DSH.*

---

## 核心能力 / Core Capabilities

### 1. Herdr 本地与多机联邦编队 (Local & Remote Federation)
- **零配置发现与按需连接**：自动读取 `herdr machine list` 与 `~/.ssh/config` 中的远程 SSH 主机，默认保持关闭不主动建隧道；在连接管理中心或插件配置页按需开启单机隧道、执行 4 步连通诊断，或点击「连接全部可达」一键接入。
- **低延迟双模传输**：POSIX 远程主机优先通过非交互式 SSH Unix Socket 隧道（`BatchMode=yes`，断线指数退避重连）直连远端 Herdr 事件流，受限环境自动降级至 CLI 通道。
- **跨机派活与 Worktree 隔离**：支持在本地或已连接的远程主机上一键派发 `claude`、`codex`、`pi`、`opencode`、`agy` 会话，可选自动创建独立 Git Worktree，避免并行改动冲突。
- **12 图监控指挥舱与语义拓扑**：提供零依赖多维 SVG 可视化图表（状态分布环形图、60 分钟三序列堆叠面积图、Token 流向桑基图、五维效能雷达、24 小时活跃热力矩阵、工具调用矩形树图、P50/P90/P99 耗时直方图、上下文水位气泡矩阵、舰队吞吐与完成健康标尺、Token 缓存排行、多机负载与 60 分钟实时泳道）以及工作区—编码 Agent—外部 Bot 与 Swarm Workers 三层语义拓扑。

### 2. 清晰左侧名册与交互式树状导航 (Clear Sidebar & Interactive Trees)
- **双行精排与高效控制**：左侧名册以清晰的真实任务标题（`sessionTitle`）与单行摘要呈现，支持**双击内联重命名**、**置顶收藏**（持久化至本地存储）、**隐藏空 Shell** 过滤以及悬停无抖动快捷操作（钉到右栏 / 打开终端）。
- **丝滑交互树状结构**：名册树模式、Worktree 树、Tab 分屏蓝图与主机层级树均配备 **1px 悬停高亮缩进导轨**、**折叠父节点实时状态聚合**（运行中 / 待处理 / 已完成）以及完整键盘树导航（`↑` / `↓` / `←` / `→` / `Enter` / `F2`）。

### 3. `agy` Swarm 深度渲染、固定底部运行态与斜杠输入 (Rich Dialogue & Runtime Dock)
- **多运行时 Transcript 与 Swarm 编排渲染**：原生解析 `agy`、`claude`、`codex`、`pi` 会话记录，自动剥离系统包装标签、精准配对工具调用与耗时，内置多 Agent 上下文压缩折叠卡（Compaction）与 `agy` Swarm 编排进度卡片。
- **固定底部运行态与遥测坞**：左侧以轻量胶囊展示真实轮次、Token 与缓存命中率、上下文进度环；右侧固定呈现当前运行态配置（如 `auto · Orchestrator · Gemini 4 Neon · xhigh`），切换 Tab 始终清晰稳固。
- **DSH 原生输入体验**：
  - 行首 `/` 呼出分组斜杠菜单（舰队控制 `/diff` `/tui` `/ssh` `/handoff` `/interrupt` `/compact` 与按 Agent 类型匹配的原生命令），参数命令提供二级 `PopupSelectView` 选择卡，高危命令弹出 `RiskConfirmation` 确认。
  - `@` 支持面包屑层级下钻引用工作区目录与文件（Git 已修改优先）、`@diff`、`@git`（含最近提交）、`@worktree`、`@context` 及在线 Agent 摘要/Diff/屏幕；支持两步 `Backspace` 防误删芯片与大段粘贴自动折叠。

### 4. 零卡顿 xterm.js + PTY / SSH 交互终端 (Zero-Jank Terminal)
- **差异行补丁与同步输出（DEC 2026）**：消除全屏清屏闪烁与双光标重影，结合串行 FIFO 输入微批量队列与低延迟脉冲回显，打字与交互操作流畅如原生终端。
- **三模一键切换**：支持 Pane 实时画面、Herdr 原生 PTY 附着以及本机 Shell / 远程 SSH 交互终端，并在终端内原生响应主题色与对比度。

### 5. GitLens 级代码变更 Diff (Pro Git Diff)
- **Staged / Unstaged 双区块文件树**：支持单文件与批量暂存/取消暂存、粘性文件头、Hunk 间隐藏上下文按需展开、右侧变更概览缩略条与软换行开关。
- **键盘审阅流**：支持 `j` / `k` 跳转 Hunk、`[` / `]` 切换文件，按 `c` 可在当前代码行直接插入内联批注发回 Agent。

### 6. 外部 Bot 托管与安全写策略 (External Bots & Write Safety)
- **外部 Bot 接入**：通过标准 HTTP 接口（`/plugin/fleet/bots/register`、`/heartbeat`、`/events`）接入自定义 Webhook、守护进程或 IM 机器人，与编码 Agent 共享名册、拓扑与交接能力。
- **三档安全锁与严格并发保护**：服务端强制校验 `all` / `dsh-only` / `read-only` 全局写策略及远程单机只读保护；审批操作严格校验屏幕修订号（`expectRevision`），屏幕变化时返回 `409 screen-changed` 拒绝盲写。

---

## 快速上手 / Quick Start

1. 确保本地已启动 `herdr`，在 DSH 左侧导航栏点击 **Agent 舰队** 图标进入控制室。
2. 如需管理远程主机，在 **连接管理** 或 **插件 → Agent 舰队** 页面查看自动发现的主机列表或从 `~/.ssh/config` 导入，按需开启「接入舰队」与「只读保护」。
3. 常用快捷键：
   - `⌘K` / `Ctrl+K`：打开全局命令面板（跳转会话、Worktree、远程主机、重命名会话、切换名册视图）
   - `j` / `k`（或 `↑` / `↓`）：切换名册中的 Agent（结构树内支持 `←` / `→` 折叠展开与 `F2` 重命名）
   - `⌘⌥A`：跳转到下一个待审批或需人工关注的 Agent
   - `/`：聚焦搜索栏（在输入框行首输入 `/` 呼出斜杠命令菜单）
   - `Esc`：收起抽屉、重命名输入或弹层
