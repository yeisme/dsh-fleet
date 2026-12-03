# DSH Fleet V25 产品设计规范（Product Spec · 定稿）

> **版本**：V25（双轨解耦 · Zed 式原生 ACP 导入 · Herdr 零写入远程视口 · 全局 UI 减法重构）  
> **状态**：已通过 `/grill-me` 需求对齐 + `claude --model opus --permission-mode plan` 架构评审定稿  
> **关联文档**：
> - 架构计划与可行性分析：[V25-ARCHITECTURE-AND-FEASIBILITY.md](./V25-ARCHITECTURE-AND-FEASIBILITY.md)
> - 施工任务拆解与验收标准：[V25-TASKS.md](./V25-TASKS.md)

---

## 1. 一句话产品目标

将 **Agent 舰队 (`dsh-fleet`)** 从「重桥接、多悬浮、BI 仪表盘化」收束为**清晰的双轨架构**：
1. **原生 ACP 轨道（Zed 对齐）**：外部 ACP 智能体（Claude Code / Codex / OpenCode 等）独占 DSH 原生侧栏对话，支持**新建 + Zed 式导入历史对话并续聊**，100% 复用 DSH 原生消息/工具/审批/Diff/模型/权限组件。
2. **Herdr 远程视口轨道（零写入纯前端）**：Herdr（本机与 SSH 远程主机）上运行的其他 Agent **彻底不再导入到 DSH 侧栏会话库**，仅在「Agent 舰队」与右侧栏按需渲染实时结构化流 / 终端 PTY / Git Diff，支持轻量接管（发消息、审批、`ctrl+c` 中断），关掉即走。
3. **全局与舰队 UI 大减法**：清除 DSH 主对话中的所有多余悬浮条/托盘/弹窗/不明引导卡，将「Agent 舰队」收敛为 **3 个清晰一级视图**，下线冗余 ECharts 图表墙与生产态调试控件。

---

## 2. 核心产品裁决（含 Claude Review 开放问题定案）

| # | 议题 | 定稿裁决 |
|---|---|---|
| **D1** | **双轨归属边界** | `fleet-acp-*` 且 `origin ∈ {'user', 'import'}` 是**唯一**进入 DSH 左侧栏的外部会话。Herdr 彻底零写入；Teams 拉起的 ACP 成员标记 `origin: 'team'`，**不污染左侧栏**。 |
| **D2** | **历史 `fleet-herdr-*` 清理** | 升级首启前执行显式、幂等、可回滚的 `v25-herdr-purge` 迁移：仅对 `fleet-herdr-*` 执行宿主公开的 `archiveSession` + 双查 `detachSession`（live + raw）+ binding tombstone，**绝不直接改写宿主 `workspace.json`**，绝不误删用户手建工作区。 |
| **D3** | **ACP 续聊四级阶梯** | 修正为 **L1a `session/resume` → L1b `session/load`（回放模式）→ L2 适配器声明式恢复钩子 → L3 新会话 + `pendingHandoffContext` 摘要注入**。CLI 交互式 TUI `--resume` 归属 Herdr 轨，不混入 ACP 轨。 |
| **D4** | **AGY 历史对话定位** | AGY 当前无原生 ACP 入口：导入选择器照常发现并预览本机 AGY 历史对话（`~/.gemini/antigravity-cli/brain` + `conversation_summaries.db`），支持「导入只读副本」或「以 L3 摘要方式交由用户选定引擎续聊」（明确展示 `摘要续聊` 徽标）。 |
| **D5** | **只读副本发消息行为** | 拦截发送并在对话内联展示两个动作：**「续聊（拉起原引擎 / 摘要续聊）」** 与 **「Fork 到 DSH 原生新对话」**，不静默发送或擅自创建会话。 |
| **D6** | **历史回填上限** | 默认回填最近 **200 轮**（导入确认面板可调整）；更早历史折叠为来源提示并标记 `historyState: 'partial'`。 |
| **D7** | **内联告警与 `dock` 槽位** | 保留 `conversation.input.dock` 槽位注册，但**健康状态下严格返回 `null`（0 DOM 节点）**；仅在 `disconnected`（断连重连）、`needs-auth`（一键认证）、宿主缺失 `userQuestions` 兜底表单、`readonly` 提示时渲染极简单行内联条。 |
| **D8** | **视口内「带上下文开新对话」** | 允许保留。该动作创建的是普通 DSH 原生会话（无 `fleet-` 前缀、无 binding、无后台同步），属于用户主动发起的 DSH 原生动作，与 Herdr 零写入不变量完全正交。 |

---

## 3. 明确边界（做什么 vs 明确不做什么）

### 做什么（In Scope）
- **双轨解耦与安全迁移**：彻底剥离 Herdr 到 DSH 的桥接/同步/重命名/建会话链路；修复绑定文件原子写与 fail-closed 自愈、补齐 `DSH_HOME` 隔离、在源头彻底移除 `DSH (ACP)`。
- **原生 ACP Zed 式导入与使用**：
  - 混合发现：本地 SQLite 索引优先（≤300ms 首屏、打开面板 0 子进程）+ 按需/SWR 富化 ACP `session/list`；
  - 导入选择器：按工作区/引擎/关键词筛选，预览最近一轮摘要，支持「导入并续聊」与「仅导入只读副本」，重复导入幂等打开已有会话；
  - 入口：工作区右键「导入历史对话」、ModelSelect/新会话菜单入口、「节点与引擎」视图；
  - 对话内 100% 复用 DSH 原生组件（消息、思维链、工具调用、审批、`<DiffBlock>`、`ModelSelect`、`PermissionSelect`、`/` 补全）；原 Dock 中的「续接当前上下文切换引擎」收口进 `ModelSelect → 运行引擎`，「Git 快照」收口进会话右键菜单与 `/checkpoint`。
- **Herdr 零写入纯前端远程渲染**：
  - 按「本机 / 远程 SSH 节点（如 `s101`）」分组呈现活跃外部 Agent；
  - 点击直接在右侧栏（保留 `sidebar.right.pane.tab` + `fleet` resource 协议）或「实时运行」分屏视口渲染 **对话流 / 终端 PTY / Git Diff**；
  - 新建远程结构化流（SSH ControlMaster + 增量 `tail -F`）与远程 Git Diff 数据面，所有资源受 `ViewportLease` 管理，**关闭面板即释放**；
  - 支持轻量接管：发指令（上限 64KB + 限速 + 审计）、审批（带 `expectRevision` 防过期）、中断（严格 `ctrl+c`），全程零写入 DSH 会话库。
- **全局与舰队 UI 大减法**：
  - 移除 `conversation.input.left`（`FleetComposerChip` + `StatusTray`）、`conversation.input.right`（`FleetComposerAlert`）、`sidebar.session.row.hover`（`FleetSidebarSessionHover`）、`sidebar.right.tab.guide.entry`（`FleetGuideCard`）、`conversation.view`（`FleetHerdrTerminalView`）；
  - `conversation.input.dock` 降级为「健康态返回 `null` 的极简 ACP 内联告警」；
  - 「Agent 舰队」主页面收束为 **3 个一级视图**：
    1. **实时运行 (`live`)**：本机/远程 Herdr 活跃 Agent + 实时视口 + 统一审批收件箱 + 按需切换的拓扑视图；
    2. **团队协作 (`teams`)**：飞书/微信风格多 Agent 群聊 + Bots 交互卡片控制台；
    3. **节点与引擎 (`nodes`)**：远程 SSH 主机 + ACP 引擎发现/探测与历史对话导入 + 工作区标签管理；
  - 下线 295KB+ ECharts 图表墙（含 `echarts-suite.jsx` 与 `zrender` 运行时），隐藏生产态 `Fixture` 切换器，移除 ErrorBoundary 假数据兜底，移除重复 `⌘K` 命令面板。

### 明确不做什么（Out of Scope）
- **不做**「把 Herdr pane 固定/同步到 DSH 左侧栏」的后门开关。
- **不保留** `DSH (ACP)` 自指引擎。
- **不修改** DSH 宿主源码（严守 `13` CSS 文件上限、`--dsw-*` 隔离、零 `backdrop-filter`、零原生 `<select>`、零 UI emoji、`shell: false`、feature 域隔离与 SDK 网络边界）。
- **不触碰** 生产实例 `3081`（`~/.dsh/`），所有实机验证仅在测试实例 `3082`（`~/.dsh-test/`）执行。

---

## 4. 核心用户流程

### 流程 A：像 Zed 一样导入外部历史对话并续聊
1. 用户在 DSH 左侧工作区右键点击「导入历史对话」（或在「节点与引擎 → 历史对话」进入）。
2. 选择器 ≤300ms 呈现本地索引列表（不阻塞拉起子进程），自动按当前工作区（含同仓 worktree）预过滤，并在后台按需增量富化 ACP `session/list`。
3. 用户点击某条历史记录，预览最近一轮摘要，点击「导入并续聊」（或「仅导入只读副本」）。
4. 后端确定性生成 `fleet-acp-*`（已导入则直接复用），回填最近 200 轮历史帧，按 `L1a resume → L1b load(回放) → L2 钩子 → L3 摘要` 恢复会话并透出 `resumedVia` 状态。
5. 自动打开该 DSH 原生对话；导入会话不受 80 条历史截断或 `active-24h` 偏好影响，永不误归档。

### 流程 B：零写入查看并轻度接管远程 Herdr Agent
1. 用户打开「Agent 舰队 → 实时运行」，按「本机 / `s101` 等远程节点」浏览活跃外部 Agent。
2. 点击任意节点，右侧视口建立 `ViewportLease` 并流式渲染结构化对话流（默认）或一键切到「终端 PTY / Git Diff」。
3. 用户可在视口内发指令、审批或 `ctrl+c` 中断；写操作受写策略、`expectRevision` 与审计日志保护。
4. 用户关闭视口标签页或切走后，Lease 立即释放远程 `tail` / `watcher` / PTY；DSH 左侧工作区列表保持 100% 干净。

### 流程 C：零干扰的 DSH 主对话体验
1. 用户在 DSH 主对话中使用 DSH 原生或 ACP 对话时，输入框上下左右无任何多余悬浮芯片、托盘、Dock 或侧栏划过弹窗。
2. 引擎切换（含「新开」与「续接当前上下文」）统一在官方 `ModelSelect → 运行引擎` 完成；筛选统一在官方「视图选项」完成。
3. 仅当 ACP 进程断连、需要认证或只读副本拦截输入时，在输入框上方出现极简单行内联提示条。
