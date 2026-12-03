# DSH Fleet V25 技术架构计划与可行性分析

> **评审基线**：`main @ a751415`（V24 收尾）  
> **技术评审**：`claude --model opus --permission-mode plan` 直读核心源码（~2.3 万行）深度审计 + AGY 产品裁决合稿  
> **前置规格**：[V25-PRODUCT-SPEC.md](./V25-PRODUCT-SPEC.md) · **施工清单**：[V25-TASKS.md](./V25-TASKS.md)

---

## 1. 总体可行性评估

| 架构支柱 | 可行性结论 | 核心工程重心 | 风险等级 |
|---|---|---|---|
| **1. 双轨解耦 + `v25-herdr-purge` 迁移** | ✅ **可行**（前提：先修 3 个数据安全缺陷） | 原子写绑定库 + 显式幂等迁移器 + reconcile 语义改造 | 🔴 高（涉及宿主工作区/会话） |
| **2. Zed 式原生 ACP 历史导入** | ⚠️ **有条件可行**（需先修协议回放与超时缺陷） | `acp.js` 回放模式 + `history_index` SQLite 表 + 四级恢复状态机 | 🔴 高（第三方适配器差异大） |
| **3. Herdr 零写入远程视口** | ⚠️ **本机 ~80% 就绪；远程流/Diff 需新建** | `ViewportLease` + SSH ControlMaster 增量 `tail` + 远程 Git Diff | 🟠 中 |
| **4. 全局 UI 减法 + 3 视图重构** | ✅ **完全可行**（零能力丢失，6 项能力平滑收口） | 移除 5 个槽位 + 下线 ECharts/⌘K + ~30 个测试/门禁对齐 | 🟡 低~中 |

**核心架构洞察**：
1. 现有代码已有扎实底座：`FleetBridgedAgent` 原生注册、`SessionEventMirror.#commitHistoricalItems` 历史翻译、`lib/transcripts/index.js` 游标读取与 `confineFile` 防穿越、`fleet.db` trigram FTS 索引、`sidebar.right.pane.tab` + `fleet` resource 协议。
2. 但评审暴露出 **11 个隐藏陷阱（T1–T11）**，其中 4 项原本看似「减法」，实为必须新建或先修复的基础设施（远程 transcript/Diff 数据面、`session/load` 回放去重、导入会话生命周期隔离、L2/L3 续聊定义）。

---

## 2. 隐藏陷阱清单（T1–T11）与架构裁决（R1–R8）

### 2.1 评审发现的 11 个关键陷阱

| 编号 | 严重度 | 现状根因（精确源码位置） | V25 若不修复的后果 |
|---|---|---|---|
| **T1** | 🔴 | 移除 `panes` 输入后，`dsh-workspace-sync.js:1034-1076` 的 `toHide` 会在首次 reconcile 隐式归档/解绑并触发 `cleanupStaleWorkspaces` | 无日志、不可回滚的静默数据清理 |
| **T2** | 🔴 | `cleanupStaleWorkspaces` 判定 `canDelete = isManaged \|\| hadFleetSession \|\| ...`（`:794`），且未计入已归档原生会话 | **误删用户手建工作区** |
| **T3** | 🔴 | `createBindingStore.persist` 使用非原子 `fsp.writeFile`（`:103`），`read` 吞掉 `SyntaxError` 退回空表（`:90-92`） | 绑定文件损坏触发大面积误归档（吞噬导入的 ACP 用户资产） |
| **T4** | 🔴 | `acp-history.js:5,49-54` 索引截断 80 条，叠加 `workspace-sync-prefs.js:593-595` 的 `active-24h` / `hideDormantHours` | **导入三周前的历史对话，下一轮 reconcile 立刻被自动归档** |
| **T5** | 🔴 | `acp.js:2469-2492,1986-1988` 未区分 `session/load` 回放与实时流；`session-event-mirror.js:977-986` 不收尾 `activeStream` | 回放重复追加 JSONL、`acp-f:1..n` 撞车、重连后首条回复把整段回放拼进同一气泡 |
| **T6** | 🟠 | `remote-herdr.js:518-545` 固定返回 `no-transcript`；`data-plane/ssh.js:5` 固定返回 409 `remote-unsupported` | 远程 Herdr 结构化对话流与 Git Diff 完全空白 |
| **T7** | 🟠 | `claude --resume` / `codex resume` 启动的是交互式 PTY TUI，而非 ACP JSON-RPC 流 | 无法作为 ACP 轨的 L2 降级 |
| **T8** | 🟠 | `acp-discovery.js` 无 AGY 预设；`locate.js` 无 OpenCode 本机适配器 | AGY 无法 L1 续聊（走只读或 L3 摘要）；OpenCode 仅靠 `session/list` 发现 |
| **T9** | 🟡 | V24 仅在 UI 层过滤 `dsh-acp`，`acp-discovery.js:52-63`、`mode-bridge.js`、`fleet-llm-adapter.js` 仍残留预设与路由 | 后端接口与测试仍暴露冗余 `dsh-acp` |
| **T10** | 🟠 | `ssh-mux.js:57`、`memory/db.js:17`、`acp-history.js:9` 硬编码 `~/.dsh` | 3082 测试实例有污染 `~/.dsh` 生产目录的风险 |
| **T11** | 🟠 | `team-orchestrator.js:1953-1963` 传 `runtime` 但 `createBridgedSession` 读 `engine`，且 reconcile 镜像所有 ACP 会话 | Teams 拉起的 ACP 成员会灌入 DSH 左侧栏造成新污染 |

### 2.2 八项强制架构裁决（R1–R8）

- **R1（ACP 一等公民化）**：`session-bindings.json` 升级 `schemaVersion: 2`，每条 binding 增加 `origin: 'user' | 'import' | 'team' | 'handoff'`、`pinned: boolean`、`family`、`nativeSessionId`、`mode: 'live' | 'archive'`、`importWatermark`、`recovery: { level, resumedVia, at }`。reconcile 对 ACP **只增不删**，且仅 `origin ∈ {'user', 'import'}` 进侧栏；进程停止、80 条截断、可见性偏好**均不得**触发归档。
- **R2（迁移先行 + 禁止误删工作区）**：`v25-herdr-purge` 必须在 V25 首次 reconcile **之前**执行，具备写日志、幂等、可回滚与 `dryRun`。工作区自动删除默认关闭，仅当「属于 `managedWorkspaceIds`、非受保护工作区、且 live 与 raw 两份列表均无任何 sessionId」时才允许删除。
- **R3（原子写 + Fail-Closed 自愈）**：`createBindingStore` 改用 `writeTmp → fsync → rename` 原子写（复用 `lib/herdr/machines.js:10` 模式）；遇到损坏一律 fail-closed（停止一切清理），生成 `.corrupt` 备份，并支持从宿主会话 meta（`fleetBridge / engine / paneId`）重建绑定。
- **R4（四级续聊阶梯）**：`L1a session/resume → L1b session/load(回放模式) → L2 适配器声明式恢复钩子(探针验证后开启) → L3 session/new + pendingHandoffContext 摘要注入`。
- **R5（ACP 回放模式 + 进度超时）**：`acp.js` 新增 `replayMode: 'capture' | 'suppress'`（首次导入用 `capture` 作为历史源，重连用 `suppress` 彻底抑制回放写入 JSONL/live stream）；`session/load` 超时改为「每收到 `session/update` 重置 15s，硬上限 180s」，禁止静默降级，`resumedVia` 必须透传前端。
- **R6（Herdr 零写入不变量 + Lease 生命周期）**：静态与动态双重测试保证 Herdr 视口对宿主 `sessions.create/append`、`workspaceRegistry.*`、`bindingStore.*` 调用为 **0**；所有远程 tail/watcher/PTY 受 `ViewportLease` 托管，关闭即释放。
- **R7（源头清除 `dsh-acp`）**：从 `acp-discovery.js`、`mode-bridge.js`、`fleet-llm-adapter.js`、`native-chat-bridge.jsx` 彻底删除 `dsh-acp`；历史 `agentKind: 'dsh'` 绑定平滑迁移为只读。
- **R8（模块边界合规）**：跨视图复用的导入选择器放入 `src/bridge/` 或 `src/ui/`（严守 `test/boundaries.test.mjs` 禁止 `src/features/*` 互相 import）；所有网络/SSE 调用统一经 `src/sdk/` 暴露。

---

## 3. 专题架构设计

### 3.1 专题一：双轨解耦与 `v25-herdr-purge` 迁移

#### Herdr 写入触点清理矩阵
- **后端删/改**：
  - `lib/app/compose.js:226-230`：删除喂给 reconcile 的 `panes` getter；
  - `lib/bridge/dsh-workspace-sync.js`：删除 `collectVisible(..., 'herdr')`、`paneParts`、`syncHerdrSession` 监听、反向标题同步 herdr 分支、`createBridgedSession` / `switchBridgedSessionEngine` 的 herdr 分支；`bindingSessionId` 仅允许 `'acp'`；`bridgePane` 对 herdr 返回 `{ ok: false, reason: 'herdr-zero-write' }`；
  - `lib/bridge/fleet-bridged-agent.js`：默认 `runtime` 改为 fail-closed（非 `acp` 拒绝注册），删除 herdr 派发分支；
  - `lib/bridge/session-event-mirror.js`：保留 `normalizeHerdrFrame` 与 `#commitHistoricalItems` 并抽离为通用 `importTranscriptFrames()` 供 ACP 导入流水线复用；
  - `shared/contracts/mode-bridge.js`、`lib/bridge/fleet-llm-adapter.js`、`src/bridge/model-directory-bridge.js`：删除 `fleet-herdr` 虚拟 provider；
  - `lib/api/routes/workspace-sync.js`：`spawn` / `bridge-pane` / `switch-engine` 遇 herdr 返回 `409 herdr-zero-write`；
  - `lib/fleet/team-orchestrator.js:1953-1963`：herdr 成员改直连 `fleetService.spawn`，ACP 成员显式标 `origin: 'team'`（修复 `runtime`/`engine` 参数错配）。
- **前端删/改**：移除 `main.js:495-568` `FleetHerdrTerminalView`、`model-engine-options.jsx` 的「Herdr 终端」分组、`sidebar-workspace-slots.jsx` 的 Herdr 过滤/同步开关、`pane-view.jsx` 的「打开原生对话」桥接按钮。

#### 幂等迁移状态机 `v25-herdr-purge`
- **触发时机**：`attachDshWorkspaceSync.attach()` 首次 `reconcile()` 前执行，持 `inflight` 单飞锁，暂停 10s 周期定时器。
- **日志文件**：`<DSH_HOME>/fleet/migrations/v25-herdr-purge.json`（原子写，`state ∈ {planned, applying, done, aborted, rolled-back}`）。
- **六步流水线**：
  1. **Preflight**：确认宿主 `workspaceRegistry` + `sessions` 已注入且 `session-bindings.json` 解析有效（否则推迟或 fail-closed 中止）。
  2. **Plan**：目标集 `T = {binding.runtime === 'herdr'} ∪ {live/raw sessionIds 匹配 /^fleet-herdr-/}`；强断言 `T ∩ /^fleet-acp-/ = ∅` 且无非 `fleet-` 会话，失败立即 `aborted`。
  3. **Backup**：备份 `session-bindings.json.v24.bak` 与 `workspace-sync.json.v24.bak`。
  4. **Apply（先查后写）**：释放 live agent → `eventMirror.detachSession` → 未归档则 `archiveSession(sid)` → 对 live 与 raw 两个集合均执行 `detachSession(sid)`（满足宿主 `validateStoredState` 一致性）→ binding 写 tombstone `{ hidden: true, purgedAt, purgedBy: 'v25' }`。
  5. **Prefs & Workspaces**：清理 `workspace-sync.json` 中的 herdr 键；仅对满足 R2 严格条件的托管空工作区执行 `delete`。
  6. **Commit & Observability**：写入 `state: 'done'`；提供 `GET /plugin/fleet/migrations(?dryRun=1)` 与 `POST /plugin/fleet/migrations/v25-herdr-purge/rollback`（供降级 V24 回滚）。

---

### 3.2 专题二：Zed 式原生 ACP 历史导入架构

#### 协议抽象与能力探针
- **统一恢复抽象**（兼容 ACP v1 与未来 v2 `session/resume{replayFrom}`）：
  ```js
  RecoveryStrategy.recover({
    nativeSessionId,
    cwd,
    replay: 'none' | 'full' | { from: lastMessageKey },
  })
  // v1: none -> session/resume; full -> session/load (replayMode:'capture'|'suppress')
  // v2: { from } -> session/resume { replayFrom }
  ```
- **能力探针与缓存**：`POST /plugin/fleet/acp/presets/:id/probe` 拉起进程执行 `initialize` 后退出，结果缓存至 `<DSH_HOME>/fleet/acp-capabilities.json`（键：`realpath(bin) + mtime + argv`，TTL 24h）。**绝不硬编码第三方适配器支持度**。
- **协议清理**：删除非标 `session/context` / `agentCapabilities.contextSeed`（或移入 `_meta`）；删除会产生额外 assistant 回复的 `seedSummary` `session/prompt`，L3 统一复用 `pendingHandoffContext`（摘要上限提升至 6000–8000 字，含工具与文件清单）。

#### 冷启动防卡顿预算（本地优先 + SWR）
- **首屏预算**：打开选择器 **≤300ms**，拉起子进程数 **0**。
- **数据层**：`fleet.db` 升级 `user_version = 2`，新增 `history_index` 表 + trigram FTS（无 `node:sqlite` 时回退内存索引）：
  ```sql
  CREATE TABLE history_index (
    key TEXT PRIMARY KEY,
    engine TEXT NOT NULL,
    preset_id TEXT,
    native_session_id TEXT NOT NULL,
    cwd TEXT,
    project_root TEXT,
    title TEXT,
    created_at INTEGER,
    updated_at INTEGER,
    message_count INTEGER,
    last_user TEXT,
    last_assistant TEXT,
    sources TEXT,       -- JSON: ['acp-list','transcript','fleet-history']
    capabilities TEXT,  -- JSON: { resume: 'acp-resume'|'acp-load'|'adapter-hook'|'summary'|'none' }
    transcript_path TEXT,
    file_sig TEXT,
    imported_session_id TEXT,
    import_mode TEXT
  );
  ```
- **增量扫描与富化**：本地增量扫描仅 `stat` + 读文件头（Claude `projects/<cwd>/<uuid>.jsonl`、Codex `listRollouts` 过滤子 Agent、AGY 只读 `conversation_summaries.db`、Pi `~/.pi/agent/sessions`）；`session/list` 仅在能力缓存为 true 且用户切到该引擎（或无本地适配器的 OpenCode）时经 `lib/core/process-scheduler.js` 低优先级队列（全局并发 1，单引擎超时 8s，TTL 5m / SWR 30m）触发，结果经 SSE `acp-history:history-updated` 增量推送。
- **去重与幂等**：主键 `${family}:${nativeSessionId}`，次级指纹 `sha1(family | realpath(cwd) | firstUser512 | floor(createdAt/120s))`；导入会话 ID 确定性派生 `bindingSessionId('acp', `${family}-${nativeSessionId}`)`，重复导入直接复用打开。

#### REST / SDK 契约（`src/sdk/domains/acp.js` + `shared/contracts/history.schema.json`）
- `GET /plugin/fleet/acp/history?workspacePath=&engine=&q=&cursor=&limit=50&refresh=0`
- `GET /plugin/fleet/acp/history/:key/preview?turns=1`
- `POST /plugin/fleet/acp/history/import`（`{ key, mode: 'continue'|'readonly', workspacePath?, presetId?, strategy?, historyTurns?: 200, idempotencyKey }` → `202` 异步导入 / `200 reused:true`）
- `GET /plugin/fleet/acp/history/imports/:importId`
- `POST /plugin/fleet/acp/sessions/:sessionId/reconnect`
- `POST /plugin/fleet/acp/presets/:id/probe`
- SSE 频道 `acp-history`：`history-updated` | `import-progress` | `import-done`

---

### 3.3 专题三：Herdr 零写入纯前端远程渲染架构

#### 新模块 `lib/fleet/viewports.js`（`ViewportLease` 模型）
- **Lease 键**：`machine:paneId`，管理 `transcript`、`screen`、`diff`、`status` 四通道与引用计数。
- **本机增量流**：`fs.watch`（250ms 防抖，不可用回退 1s `stat`）+ `readFrames({ after: cursor })` 增量推送，替换当前 `pane-view.jsx` 每次全量重读尾部 40 帧的低效做法。
- **远程结构化流（补齐 T6）**：
  1. **一次定位**：通过 `RemoteExecPool.runScript(target, 'python3', REMOTE_LOCATE_PY, [kind, cwd, sessionValue])` 复刻 `confineFile` 校验，返回 `{ path, dev, ino, size }`（无 `python3` 时降级 PTY）。
  2. **增量 tail**：`ssh <SshMux> -- <target> tail -c +<offset+1> -F -- <path>`（严格 argv 数组、`shell: false`），字节流交本地 `lib/transcripts/reader.js` 解析；首开取 2MB 尾窗；每主机限额 4 条 tail（独立于短命令 3 并发槽），全局上限 16 条；`inode` 变更或文件截断触发 `reset`。
- **远程 Git Diff（补齐 `SshDataPlane.git()`）**：仅 Diff 标签可见时计算，由写类工具结果或手动刷新防抖触发；执行 `git -C <cwd> status --porcelain=v2 -z` + `git diff --numstat`，单文件 patch 按需拉取，按 `(host, cwd, HEAD, index mtime)` 缓存进 `RemoteCache`。
- **关闭即释放三重兜底**：
  1. `fleet` resource `open(address, { signal })` 监听 `signal` abort 立刻 `DELETE /viewports/:id`（改造 `main.js:932-945`）；
  2. React 组件 `useEffect` cleanup；
  3. 服务端 SSE 断开 + 20s 无心跳自动 GC；PTY 关闭后宽限 15–30s 回收（显式「钉住」才保留 30m）。
- **REST & SDK（`src/sdk/domains/viewports.js`）**：`POST /plugin/fleet/viewports`、`GET /plugin/fleet/viewports/:id/stream`、`POST /plugin/fleet/viewports/:id/heartbeat`、`DELETE /plugin/fleet/viewports/:id`。
- **安全与审计**：写策略 `read-only` / `dsh-only` / `all`（远程写需 `all`）、`expectRevision` 防过期审批、按键白名单（中断严格 `ctrl+c`）、发送文本上限 64KB + 2 req/s 限速 + `memory.recordAudit` 审计。

---

### 3.4 专题四：全局 UI 减法、能力收口与 3 视图信息架构

#### 槽位清理与能力收口表
| 原槽位 / 组件 | V25 动作 | 能力收口位置（零功能丢失） |
|---|---|---|
| `conversation.input.left` (`FleetComposerChip` + `StatusTray`) | **移除** | 左侧导航「Agent 舰队」+ `⌘⌥A` + `/fleet` |
| `conversation.input.right` (`FleetComposerAlert`) | **移除** | 左侧导航图标红点徽标 |
| `sidebar.session.row.hover` (`FleetSidebarSessionHover`) | **移除** | 保留行内 `leading` 图标与 `trailing` 状态标签 |
| `sidebar.right.tab.guide.entry` (`FleetGuideCard`) | **移除** | 保留 `sidebar.right.pane.tab` 与 `fleet` resource 协议 |
| `conversation.view` (`FleetHerdrTerminalView`) | **移除** | 归入「实时运行」与右侧 `FleetPaneView` 视口 |
| `conversation.input.dock` (`FleetBridgeInputDock`) | **替换为极简内联告警** | 健康态返回 `null`；仅渲染 `disconnected` 重连、`needs-auth` 一键认证、宿主缺 `userQuestions` 兜底表单、`readonly` 提示。原 Dock 的「续接上下文切引擎」迁入 `ModelSelect → 运行引擎`，「Git 快照」迁入会话右键菜单与 `/checkpoint`，「计划清单」镜像进原生消息流 |

#### 「Agent 舰队」3 视图架构与瘦身
- **`live` 实时运行**：原 `monitor`（移除 ECharts）+ 按需切换的 `topology` + `UnifiedInboxDrawer` + 本机/远程 Herdr 视口。
- **`teams` 团队协作**：原 `teams` + `bots`（将 `connections/sections/bots` 迁入 `src/features/teams/` 满足 `boundaries.test.mjs`）。
- **`nodes` 节点与引擎**：远程 SSH 主机 + ACP 引擎发现/探测/历史导入 + 工作区标签管理 + 工具链状态（去掉所有 Herdr 桥接同步开关）。
- **兼容路由**：`normalizePageView` 将 `monitor`/`topology` 映射至 `live`，`connections` 映射至 `nodes`；同步更新 `main.js:59` `FLEET_VIEW_NAMES`。
- **Bundle & CSS 瘦身**：移除 `charts.jsx` (155KB) + `chart-options.js` (141KB) + `echarts-suite.jsx` (49KB) 及 `zrender` 运行时、移除 `FleetCommandPalette` (`⌘K`)、移除 ErrorBoundary `onFallbackDemo` 假数据兜底、`Fixture` 下拉仅 `devMode` 可见；保持恰好 **13 个 CSS 文件**（复用 `12d-composer.css` 承载内联告警与导入器样式），并把 `bundle-budget.test.mjs` 收紧至「新体积 + 10%」且断言 `!code.includes('zrender')`。

---

## 4. 风险矩阵（K1–K15）

| ID | 风险 | 概率 | 影响 | 等级 | 缓解策略 | 探测信号 |
|---|---|---|---|---|---|---|
| **K1** | 隐式清理误删用户手建工作区（T1/T2） | 中 | 极高 | 🔴 | R2 迁移先行 + 收紧删除条件 + `dryRun` | 迁移统计 & 宿主工作区前后比对 |
| **K2** | 绑定文件损坏引发大面积归档（T3） | 低 | 极高 | 🔴 | R3 原子写 + fail-closed + meta 自愈 | `.corrupt` 备份文件告警 |
| **K3** | 导入的历史会话被 `active-24h`/80 条截断归档（T4） | 高 | 高 | 🔴 | R1 `origin` 门控 + ACP 只增不删 | 导入 3 周前会话跑 reconcile 验证 |
| **K4** | `session/load` 回放重复或错拼（T5） | 高 | 高 | 🔴 | R5 `replayMode` + 合规回放 Mock | 重连前后 JSONL 行数与事件数一致 |
| **K5** | 第三方适配器能力/ID 映射与预期不符 | 高 | 中 | 🟠 | 能力探针缓存 + L3 兜底 + 3082 实测 | `acp-capabilities.json` 探针日志 |
| **K6** | `session/load` 30s 超时静默变新会话 | 中 | 高 | 🟠 | 15s 进度重置超时(180s 硬上限) + 透出 `resumedVia` | UI 降级徽标 |
| **K7** | 开导入面板拉起多进程卡死 | 中 | 中 | 🟠 | 本地索引优先 + 能力缓存 + 并发 1 限流 | 冷开面板 `spawn === 0` & p95 < 300ms |
| **K8** | 远程 SSH tail / PTY 泄漏 | 中 | 中 | 🟠 | `ViewportLease` + 三重释放 + 限额 + GC | `diagnostics` 活跃句柄计数 |
| **K9** | 移除 Dock 后认证/提问无交互入口 | 中 | 中 | 🟠 | 内联告警承接 `needs-auth` & 提问兜底 | 缺失 `userQuestions` 宿主单测 |
| **K10** | 3082 测试污染 `~/.dsh`（T10） | 中 | 高 | 🟠 | Phase 0 补齐 `DSH_HOME` 隔离 + grep 守卫 | `~/.dsh` 文件 mtime 审计 |
| **K11** | 宿主 `delete`/`archive` 级联语义未知 | 中 | 高 | 🟠 | 3082 实测 + 仅用可逆操作 | 3082 迁移演练日志 |
| **K12** | ~30 个旧测试大改引入回归 | 高 | 中 | 🟠 | Phase 0 先补 V24 特征测试 + 反向断言先行 | CI 全量测试 |
| **K13** | `taste-gate` 改名后空转静默通过 | 中 | 中 | 🟡 | 新增「找不到 scope root 必败」硬断言 | 门禁输出校验 |
| **K14** | 远端缺少 `python3` 或 `git` | 中 | 低 | 🟡 | 能力探测平滑降级 PTY / 只读提示 | `capabilities()` 返回值 |
| **K15** | 导入历史复制敏感密钥进宿主 DB | 中 | 中 | 🟡 | 预览确认 + 默认 200 轮上限可调 | 导入前预览交互 |
