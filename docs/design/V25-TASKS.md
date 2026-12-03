# DSH Fleet V25 施工任务拆解与工程验收清单（Tasks & Verification Spec）

> **调度原则**：遵循 `product-dev-chain`（AGY 控节奏与验收 → Codex 按 Lane 并行施工）  
> **总预估工作量**：23 ~ 32 人日（4 个 Phase）  
> **关键路径**：`Phase 0 → Phase 1 (Lane A) → Phase 2 (Lane A → Lane B)`；`Phase 3 (Lane A)` 可在 Phase 1 完成后与 Phase 2 并行。  
> **关联文档**：[V25-PRODUCT-SPEC.md](./V25-PRODUCT-SPEC.md) · [V25-ARCHITECTURE-AND-FEASIBILITY.md](./V25-ARCHITECTURE-AND-FEASIBILITY.md)

---

## 0. 全局文件租约与防冲突铁律

1. **热点文件单负责人锁**：在同一 Phase 内，以下 4 个热点文件**仅允许一个 Lane 修改**，严禁多 Lane 并发改动产生合并冲突：
   - `lib/app/compose.js`
   - `src/main.js`
   - `lib/api/routes/index.js`
   - `src/sdk/domains/acp.js`
2. **仓库硬规（每个 Phase 合流前必过）**：
   - `bun run build:client && bun run check && bun run test` 全绿；
   - 严格 **13** 个 CSS 文件、`--dsw-*` 仅存于 `00-tokens.css`、零 `backdrop-filter`、零原生 `<select>`、零 UI emoji、零 `state-done-`、所有子进程 `shell: false`；
   - `src/features/*` 间零互相 import，UI 层零裸 `fetch` / `EventSource` / `/plugin/fleet/` 字面量；
   - 严禁触碰生产实例 `3081`（`~/.dsh/`），所有实机验证均在 `3082`（`~/.dsh-test/`）。

---

## Phase 0：安全网与止血（2 ~ 3 人日 · 风险低）

> **目标**：先堵住 3 个数据安全漏洞（T3、T10、T5 盲区），补齐 V24 特征基线，再动任何破坏性改动。

### Task P0-1：绑定库原子写 + Fail-Closed 自愈 + `DSH_HOME` 全量隔离
- **文件租约**：`lib/bridge/dsh-workspace-sync.js`（仅 `createBindingStore`）、`lib/data-plane/ssh-mux.js`、`lib/memory/db.js`、`lib/app/modules/memory.js`、`lib/fleet/acp-history.js`、`lib/app/compose.js`
- **实现要点**：
  - `createBindingStore.persist` 改为 `writeTmp → fsync → rename` 原子写；
  - `read` 遇到损坏 JSON 时不再静默空表，置 `corrupt: true`、落盘 `.corrupt` 备份、阻断一切清理，并提供基于宿主会话 meta（`fleetBridge/engine/paneId`）的重建函数；
  - 消除 `ssh-mux.js:57`、`db.js:17`、`memory.js:8`、`acp-history.js:9` 对 `~/.dsh` 的硬编码，全部经 `resolveDshHome` / `fleetDataPath` 注入。

### Task P0-2：V24 特征测试 + 合规 ACP 回放 Mock + 止血开关与诊断骨架
- **文件租约**：`test/v25-p0-safety.test.mjs`、`test/helpers/compliant-acp-mock.mjs`、`lib/fleet/acp-capabilities.js`（新建骨架）、`lib/api/routes/diagnostics.js`
- **实现要点**：
  - 编写 V24 特征测试（固定 N herdr + M acp + K 原生会话 fixture，锁定 ACP 绑定、事件流、`mirrorWatermark`、模型/权限同步快照）；
  - 编写合规 Mock ACP Agent（真实按规范在 `session/load` 响应前先发 `session/update` 回放历史），并写 1 个暴露 T5 回放重复问题的 `.todo` 失败用例；
  - 增加 `herdrBridge: false` 短路开关（阻断新建 Herdr 桥接，不做清理）；
  - 在 `diagnostics` 中增加 `viewports/tails/ptys/watchers/sse.clients` 计数器字段及 `acp-capabilities.json` 缓存骨架。

### Phase 0 机器可验证断言
1. 将 `session-bindings.json` 截断为非法 JSON 后启动：`archiveSession` 调用次数 `=== 0`，且生成 `.corrupt` 备份文件。
2. `rg "homedir\(\), '\.dsh'" lib`（排除 `lib/core/fleet-paths.js`）匹配数 `=== 0`。
3. 开启 `herdrBridge: false` 连跑 10 次 `reconcile`：新增 `fleet-herdr-*` 绑定数 `=== 0`。

---

## Phase 1：双轨解耦、幂等迁移与全局 UI 减法（5 ~ 7 人日 · 风险高）

> **目标**：彻底切断 Herdr 写入 DSH，安全清理存量 `fleet-herdr-*`，清理所有多余悬浮槽位并完成能力收口。

### Task P1-A（后端 Lane）：双轨剥离 + `v25-herdr-purge` 迁移器 + 源头清除 `dsh-acp`
- **文件租约**：`lib/app/compose.js`、`lib/bridge/dsh-workspace-sync.js`、`lib/bridge/v25-herdr-purge.js`（新建）、`lib/bridge/fleet-bridged-agent.js`、`lib/bridge/session-event-mirror.js`、`lib/bridge/fleet-llm-adapter.js`、`shared/contracts/mode-bridge.js`、`lib/fleet/acp-discovery.js`、`lib/fleet/team-orchestrator.js`、`lib/api/routes/workspace-sync.js`、`lib/api/routes/migrations.js`（新建）、`lib/api/routes/index.js`
- **实现要点**：
  - 落地 `v25-herdr-purge` 6 步幂等迁移（Preflight → Plan 强断言 → `.v24.bak` 备份 → live+raw 双查 detach + archive + tombstone → prefs 清理 + 仅删绝对空托管工作区 → `done`），注册 `GET /plugin/fleet/migrations(?dryRun=1)` 与 `POST /plugin/fleet/migrations/v25-herdr-purge/rollback`；
  - `session-bindings.json` 升级 `schemaVersion: 2`，为存量 ACP 补 `origin: 'user', pinned: true`；reconcile 仅处理 `origin ∈ {'user', 'import'}` 且对 ACP **只增不删**；
  - 删除全部 Herdr 桥接触点（`panes` getter、`collectVisible('herdr')`、`paneParts`、`syncHerdrSession`、`fleet-herdr` 虚拟 provider、`createBridgedSession`/`switchBridgedSessionEngine` herdr 分支）；`bridgePane` / `spawn` / `switch-engine` 遇 herdr 返回 `409 herdr-zero-write`；
  - 将 `session-event-mirror.js` 中的 `normalizeHerdrFrame` + `#commitHistoricalItems` 抽离导出为 `importTranscriptFrames()`；
  - 源头删除 `dsh-acp`（历史 `agentKind:'dsh'` 迁移为只读）；修复 `team-orchestrator.js` 参数错配并为 Teams ACP 成员打 `origin: 'team'`。

### Task P1-B（前端 Lane）：移除多余悬浮槽位 + 内联告警替换 + 能力收口
- **文件租约**：`src/main.js`、`src/bridge/native-chat-bridge.jsx`、`src/bridge/acp-inline-alert.jsx`（新建）、`src/bridge/model-engine-options.jsx`、`src/bridge/model-directory-bridge.js`、`src/bridge/sidebar-workspace-slots.jsx`、`src/bridge/fleet-bridge-store.js`、`src/fleet/pane-view.jsx`、`src/fleet/nav-icon.jsx`、`src/ui/styles/12d-composer.css`
- **实现要点**：
  - 注销 `conversation.input.left`、`conversation.input.right`、`sidebar.session.row.hover`、`sidebar.right.tab.guide.entry`、`conversation.view`（`FleetHerdrTerminalView`）；待处理计数收口至左侧 `FleetNavIcon` 角标；
  - `conversation.input.dock` 替换为 `AcpInlineAlert`：健康态返回 `null`（0 DOM）；仅在 `disconnected`（重连）、`needs-auth`（一键登录）、宿主缺 `userQuestions` 兜底表单、`readonly`（续聊/Fork）时渲染极简单行条；
  - `ModelSelect → 运行引擎` 删除「Herdr 终端」分组，新增「续接当前上下文（Handoff）」分组；会话右键菜单增加「Git 快照」；`ViewOptions` 移除 Herdr 选项；`FleetPaneView` 移除「打开原生对话」桥接按钮（保留「带上下文开新 DSH 原生对话」）；
  - 启动时幂等清理浏览器 `localStorage` 中残留的 `dsh-fleet:herdr-agent-kind`。

### Phase 1 机器可验证断言
1. 运行 P0 特征测试：`fleet-acp-*` 绑定与事件序列 `deepEqual`，DSH 原生会话 seq 无变化。
2. `v25-herdr-purge` 连跑两次：第二次所有变更统计 `=== 0`；在第 `k` 步注入崩溃后重启重跑，最终状态与无崩溃完全一致。
3. 用户手建且仅含已归档原生会话的工作区在迁移后**依然存在**；`rg "bindingSessionId\('herdr'" lib` 结果 `=== 0`。
4. 100 个活跃 Herdr pane 连跑 10 次 reconcile：`sessions.create` / `sessions.append` 调用 `=== 0`。
5. 5 个已移除槽位未注册；健康 ACP 会话下 `conversation.input.dock` 渲染 DOM 为空。

---

## Phase 2：Zed 式原生 ACP 历史导入（8 ~ 12 人日 · 风险高）

> **目标**：修复 ACP 回放/超时协议缺陷，建立本地优先的历史索引与去重合并层，交付完整 Zed 式导入与四级续聊体验。

### Task P2-A（Provider Lane）：ACP 协议修复 + 能力探针 + `RecoveryStrategy`
- **文件租约**：`lib/fleet/providers/acp.js`、`lib/fleet/acp-capabilities.js`、`lib/bridge/session-event-mirror.js`、`lib/bridge/fleet-bridged-agent.js`、`lib/core/process-scheduler.js`
- **实现要点**：
  - 实现 `replayMode: 'capture' | 'suppress'`（解除 P0 的 T5 `.todo` 用例并转绿）；
  - `session/load` 超时改为「每收到 `session/update` 重置 15s，硬上限 180s」，禁止静默降级 `session/new`，显式透出 `resumedVia`；
  - 删除非标 `session/context` / `contextSeed` 与 `seedSummary` 额外 prompt，L3 统一走 `pendingHandoffContext`（6000–8000 字含工具/文件清单）；
  - 实现 `POST /plugin/fleet/acp/presets/:id/probe` 与 `acp-capabilities.json` 缓存（键：`realpath+mtime+argv`，TTL 24h）；
  - `listRemoteSessions` 补齐 `nextCursor` 分页、5m TTL / 30m SWR 缓存与 `process-scheduler` 全局并发 1 限流；
  - 抽象 `RecoveryStrategy.recover({ nativeSessionId, cwd, replay })`（预留 v2 `{ from }` 接口）。

### Task P2-B（索引与导入流水线 Lane）：SQLite `history_index` + 扫描器 + REST/SDK
- **文件租约**：`lib/memory/migrations.js`、`lib/memory/history-index.js`（新建）、`lib/transcripts/scanner.js`（新建）、`lib/bridge/acp-history-import.js`（新建）、`lib/api/routes/acp-history.js`（新建）、`lib/api/routes/index.js`、`shared/contracts/history.schema.json`（新建）、`src/sdk/domains/acp.js`、`src/sdk/adapters/{http,fixture}.js`
- **实现要点**：
  - `fleet.db` 升 `user_version = 2`，建 `history_index` + trigram FTS（无 `node:sqlite` 回退内存索引）；
  - 实现 Claude / Codex / AGY / Pi 增量扫描器（`stat` + 文件头，过滤 Codex 子 Agent 与 AGY 子会话），按主键 `${family}:${nativeSessionId}` + 次级指纹去重合并；
  - 实现导入流水线：确定性 ID 幂等复用、默认 200 轮回填 + 折叠（每 50 条事件让出事件循环，独立 `importWatermark`）、四级状态机 + 错误分类（`auth-required` / `cli-not-found` 不降级）；
  - 实现 6 个 REST 接口 + `acp-history` SSE 频道 + SDK 方法 + JSON Schema 契约测试。

### Task P2-C（导入器 UI Lane）：共享导入选择器 + 三入口 + 徽标交互
- **文件租约**：`src/bridge/acp-history-picker.jsx`（新建）、`src/bridge/sidebar-workspace-slots.jsx`、`src/bridge/model-engine-options.jsx`、`src/bridge/acp-inline-alert.jsx`、`src/main.js`、`src/ui/styles/12d-composer.css`
- **实现要点**：
  - 在 `src/bridge/` 构建共享导入选择器（经 `shell.overlay` portal 挂载，使用 `AppleSelect`，严守零 `<select>` / 零 backdrop-filter / 零 emoji），支持工作区自动预过滤、引擎/关键词检索、最近一轮预览、「导入并续聊」与「仅导入只读副本」；
  - 接入工作区右键菜单「导入历史对话」、ModelSelect 新会话入口（以及 P3-B 的「节点与引擎」入口）；
  - 展示 `L1 / 摘要续聊 / 只读副本` 语义徽标，只读副本发送时触发内联「续聊 / Fork」引导。

### Phase 2 机器可验证断言
1. 合规 Mock（list + resume）：导入后连续重连 3 次，事件数恒定，`resumedVia === 'session/resume'`。
2. 合规 Mock（仅 load）：首次导入捕获回放 1 次；重连后 JSONL 行数与 DSH 事件数均无新增。
3. 无能力 Mock：走 L3，`pendingHandoffContext` 仅在首条用户消息前置注入 1 次。
4. 2,000 个本地 transcript fixture 下冷开选择器：`spawn === 0` 且首屏 `p95 < 300ms`。
5. 同一会话同时由 `session/list` 与本地文件发现 → 列表仅 1 条；重复导入返回同一 `sessionId` 且不重复写入事件。
6. 导入 3 周前历史对话并在 `active-24h` 偏好下执行 reconcile → 会话保持可见、不被归档。

---

## Phase 3：Herdr 零写入远程视口、3 视图重构与 ECharts 下线（8 ~ 10 人日 · 风险中）

> **目标**：补齐远程 Herdr 结构化流与 Git Diff，完成「Agent 舰队」3 视图收敛，清理 ~350KB 冗余图表与命令面板，更新全部测试与门禁。

### Task P3-A（后端视口 Lane）：`ViewportLease` + 本机/远程增量流 + 远程 Git Diff
- **文件租约**：`lib/fleet/viewports.js`（新建）、`lib/fleet/providers/remote-herdr.js`、`lib/data-plane/ssh.js`、`lib/fleet/pty-bridge.js`、`lib/api/routes/viewports.js`（新建）、`lib/api/routes/index.js`、`src/sdk/domains/viewports.js`（新建）、`src/sdk/adapters/{http,fixture}.js`、`src/main.js`（仅 `resources.register` abort 释放）
- **实现要点**：
  - 实现 `ViewportLease`（`machine:paneId` 键、引用计数、心跳、20s 无心跳 GC、PTY 15–30s 宽限回收）；
  - 本机采用 `fs.watch`（250ms 防抖 / 1s 轮询回退）+ `readFrames({ after })`；
  - 远程采用 `RemoteExecPool.runScript('python3', REMOTE_LOCATE_PY)` 复刻 `confineFile` 一次定位 + `ssh <SshMux> -- <target> tail -c +<offset+1> -F -- <path>`（`shell: false`，每主机限额 4 条，全局 16 条）+ 本地 `reader.js` 增量解析；
  - 实现 `SshDataPlane.git()`（`status --porcelain=v2 -z` + `diff --numstat` + 单文件 patch 按需拉取 + `RemoteCache` 缓存）；
  - 接管动作严格校验写策略、`expectRevision`、按键白名单（`ctrl+c`）、64KB 文本上限、2 req/s 限速与 `memory.recordAudit`；
  - `src/main.js` `resources.register` 在 `signal` abort 时主动调用 `DELETE /viewports/:id`。

### Task P3-B（前端 3 视图与大瘦身 Lane）：3 视图收敛 + 下线 ECharts/⌘K + 门禁对齐
- **文件租约**：`src/app/fleet-view-impl.jsx`、`src/fleet/pane-view.jsx`、`src/features/live/**`（原 `monitor` + `topology`）、`src/features/teams/**`（迁入 `bots`）、`src/features/nodes/**`（原 `connections` 去 Herdr 同步 + 接导入器）、删除 `src/fleet/{charts.jsx,chart-options.js,echarts-suite.jsx,command-palette.jsx,status-tray.jsx,composer-chip.jsx,hover-card.jsx}`、`src/ui/primitives/command-palette.jsx`、`scripts/taste-gate.mjs`、相关 `test/*.test.mjs`
- **实现要点**：
  - 将导航收敛为 `live`（实时运行）/ `teams`（团队协作）/ `nodes`（节点与引擎），`normalizePageView` 与 `FLEET_VIEW_NAMES` 保留旧路由别名兼容；
  - `bots` 迁入 `src/features/teams/` 满足 `boundaries.test.mjs`；
  - `FleetPaneView` 改用 `src/sdk/domains/viewports.js` 增量流与远程 Diff；
  - 彻底移除 ECharts 图表墙与 `zrender`、移除 `⌘K` 命令面板、移除 ErrorBoundary `onFallbackDemo`、`Fixture` 下拉仅 `devMode` 显示（保留 `FixtureTransport` 类供单测）；
  - 更新 ~30 个旧测试断言与 `taste-gate.mjs`（改为 3 视图，并新增「找不到 scope root 必败」硬断言）；收紧 `bundle-budget.test.mjs` 至「新体积 + 10%」并断言 `!code.includes('zrender')`。

### Phase 3 机器可验证断言
1. 打开/关闭视口 20 次，2 秒内 `diagnostics` 中 `viewports / tails / ptys / sse.clients` 计数全部归 `0`。
2. 远端 transcript 追加 1KB，1 秒内送达前端，网络读取字节数 `≈ 1KB`（增量 tail 验证）。
3. 假宿主上完整跑通流程 B（打开、发消息、审批、`ctrl+c`、关闭）：`sessions.create/append`、`workspaceRegistry.*`、`bindingStore.set/update` 调用次数全部 `=== 0`。
4. 静态检查：`lib/fleet/viewports*.js` 与 `src/features/live/**` 零 import `lib/bridge/*`；CSS 文件数 `=== 13`；零 `<select>` / `backdrop-filter` / UI emoji。
5. `client.js` 不含 `zrender` 且满足收紧后的体积预算；`bun run test`、`release-verify`、`taste-gate --port=3082` 全绿；`~/.dsh`（生产 `3081`）零变动。

---

## 附：3082 实测前置验证项（Phase 2/3 启动前确认）

1. **第三方 ACP 适配器探针实测**：在 `3082` 上实测 `claude-agent-acp`、`codex-acp`、`opencode acp` 的 `initialize` 能力位与 `sessionId` 一致性，写入真实 `acp-capabilities.json` 基线。
2. **宿主 `workspaceRegistry.delete` 级联语义实测**：在 `3082` 上验证对含已归档会话工作区调用 `delete` 的行为，确保 R2 仅删绝对空托管工作区的红线无虞。
3. **AGY `conversation_summaries.db` 标题列结构实测**：确认本地 AGY 扫描器取标题字段的准确列名。
