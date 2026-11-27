# Agent 舰队 (Agent Fleet)

**在 DSH（DeepSeek Harness）中统一编排本地与远程多机 Agent 舰队。**
*Unified multi-machine Agent Fleet control room for local/remote Herdr sessions, adaptive TUI, external bots, and real-time telemetry inside DSH.*

---

## 核心能力 / Core Capabilities

### 1. Herdr 本地与多机联邦编队 (Local & Remote Federation)
- **零配置发现与按需连接**：自动读取 `herdr machine list` 中的远程 SSH 主机，默认保持关闭不主动建隧道；在插件配置页或舰队工作台按需开启单机隧道，或点击「连接全部可达主机」一键接入。
- **低延迟双模传输**：POSIX 远程主机优先通过非交互式 SSH Unix Socket 隧道（`BatchMode=yes`，断线指数退避重连）直连远端 Herdr 事件流，受限环境自动降级至 CLI 通道。
- **跨机派活与 Worktree 隔离**：支持在本地或已连接的远程主机上一键派发 `claude`、`codex`、`pi`、`opencode`、`agy` 会话，可选自动创建独立 Git Worktree，避免并行改动冲突。
- **全局拓扑与监控大盘**：提供零依赖多维 SVG 可视化图表（状态分布环形图、60 分钟三序列堆叠面积图、Token 与缓存命中排行、多机负载与延迟分布、门禁健康与审批 SLA 标尺、60 分钟实时交互泳道）以及工作区—Agent—门禁三层拓扑图。

### 2. 自适应交互 TUI 引擎 (Adaptive Interactive TUI)
- **三档无级自适应布局**：
  - **自适应铺满（Auto-Fit，默认）**：实时监听容器宽度与 Herdr 面板物理网格（`cols × rows`），按东亚全角字符宽度无级计算等宽字号，确保表格、边框与进度条零横向截断。
  - **流式重排（Reflow）**：切换至 Herdr `recent_unwrapped` 无硬折行流，像现代日志视图一样随窗口宽度自动换行。
  - **1:1 原始网格（Native）**：固定等宽字号配合自由横向滚动，适合像素级检视宽终端输出。
- **真实终端联动**：支持真滚轮回溯历史 scrollback（底部浮现回底胶囊）与 Herdr `pane.zoom` / `pane.resize` 布局联动，并支持工作台三栏自由拖拽分割宽度。

### 3. 结构化对话、斜杠指令与遥测坞 (Dialogue, Commands & Telemetry Dock)
- **多运行时 Transcript 解析**：原生读取 `agy`、`claude`、`codex`、`pi` 会话记录与屏幕摘要，呈现清晰去框化的思考、工具调用与回复流。
- **DSH 原生输入体验**：
  - 行首 `/` 呼出分组斜杠菜单（舰队控制 `/diff` `/tui` `/checks` `/handoff` `/interrupt` `/compact` 与按 Agent 类型匹配的原生命令）。
  - `@` 智能引用工作区文件（Git 已修改优先排序）、`@git`、`@worktree`、`@diff`、`@checks` 及其他在线 Agent；支持两步 `Backspace` 防误删芯片与大段粘贴自动折叠。
- **底部实时遥测坞**：以轻量胶囊展示当前会话的真实轮次/步数/生成速率、Token 消耗与缓存命中率、以及上下文窗口环形表（占用偏高时提示一键 `/compact`）；所有指标均来自真实会话记录，无数据时自动隐藏。

### 4. 外部 Bot 托管 (External Bot Hosting)
- 通过标准 HTTP 接口（`/plugin/fleet/bots/register`、`/heartbeat`、`/events`）快速接入自定义 Webhook、守护进程或 IM 机器人。
- 外部 Bot 与编码 Agent 共享统一名册、监控泳道、拓扑节点与任务交接能力。

### 5. 安全写策略与远程单机只读锁 (Write Policy & Safety Controls)
- **三档全局安全锁**：服务端强制校验 `all`（全部可写）、`dsh-only`（仅允许操作由 DSH 创建的会话）与 `read-only`（全量只读锁定）。
- **远程单机只读保护**：每台远程 Herdr 主机均可独立开启「只读保护」，允许实时观察对话、屏幕与遥测，同时彻底阻断输入、审批、派活与布局写入。
- **严格修订号并发保护（`expectRevision`）**：审批按键与回复必须携带当前屏幕修订号，若终端内容在提交前发生变化，服务端返回 `409 screen-changed` 拒绝盲写，防止误答其他确认框。
- **高危操作二次确认**：关闭面板、重启进程或移除 Worktree 均要求显式确认，所有快捷键发送遵循严格白名单。

---

## 快速上手 / Quick Start

1. 确保本地已启动 `herdr`，在 DSH 左侧导航栏点击 **Agent 舰队** 图标进入控制室。
2. 如需管理远程主机，在 DSH **插件 → Agent 舰队** 配置页查看自动发现的主机列表，按需开启「接入舰队」与「只读保护」。
3. 常用快捷键：
   - `j` / `k`（或 `↑` / `↓`）：切换名册中的 Agent
   - `⌘⌥A`：跳转到下一个待审批或需人工关注的 Agent
   - `/`：聚焦搜索栏（在输入框行首输入 `/` 呼出斜杠命令菜单）
   - `Esc`：收起抽屉或弹层
