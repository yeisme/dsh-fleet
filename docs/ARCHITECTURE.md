# dsh-fleet v0.5.0 架构规范

## 1. 产品定位（统一 ACP 内核 · 并行 Fleet 编排 · 一键 Commit/Push/PR · Linear × T3 Code × Cindy 商业级体验）

1. **统一原生 ACP 轨道（`AcpRuntime` + `AcpProcessPool` + `HistoryIndex`）**：
   - 收口至 DSH 官方 **`ctx.llm.registerAdapter` + `ctx.agents.create`**（`server/acp/adapter.js`），保留只读兼容垫片平滑承接历史 `fleet-acp-*` 会话；
   - 内置四大 ACP 引擎：**Antigravity (`agy acp`)**、**Claude Code ACP**、**Codex ACP**、**OpenCode ACP** 及用户自定义 ACP 命令（显式排除 `dsh acp` 自递归，全部 `shell: false`）；
   - **按需常驻热进程池 + 目录缓存（`server/acp/pool.js`）**：按 `${presetId}::${canonicalCwd}` 复用常驻子进程（上限 4 个、闲置 10 分钟回收），目录持久化至 `catalog-cache.json`；`acp:presets` 标注 `warmReady` 与 `hasCachedCatalog`；支持 **Cindy 式 `< 5ms` 乐观引擎热切**、一键释放热池（`POST /plugin/fleet/acp/pool/flush`）与重置外部线程上下文（`POST /plugin/fleet/acp/sessions/:id/reset-thread`）；
   - 严格暴露 `LlmResolvedModelInfo`（`context: { contextWindow: 200_000 }`, `defaultMaxTokens: 16_384`, `inputModalities: ['text', 'image']`）、`maxAttempts: 1`、结构化工具审计行（严格置于 reasoning 块内，绝不发未执行 `tool-call`）、隔离辅助 `purpose`、权限审批桥接 DSH `ctx.approval`；
   - **mtime 增量内存历史索引（`server/acp/history.js`）**：后台预热 AGY / Claude / Codex 本地记录，热查询 `< 2ms`，显式 `live=1` 合并 ACP `session/list`；
   - **便携交接与分叉（`server/acp/handoff.js`）**：12 KiB Handoff 摘要、Delta 纠偏、便携 JSON (`dsh-fleet-chat.v1`) / Markdown 导出与 2 MiB 上传导入、本机 `agy acp` 派发及无冲突 `/fleet-import`、`/fleet-handoff`、`/fleet-engine` 命令。

2. **推送驱动外部 Agent 轨道（`HerdrHub` + `TranscriptTailer` + 统一 `transport.js`）**：
   - **事件推送取代轮询（`server/herdr/hub.js`）**：单条常驻本机 Unix Socket 订阅 Herdr v22 原生 `events.subscribe`（30ms 突发合并），远程 SSH 主机按需低频同步（禁用主机绝不回退本机）；
   - **字节偏移增量尾读（`server/herdr/tailer.js`）**：强身份绑定（`realpathSync` 限定 `~/.claude|~/.codex|~/.gemini|~/.pi`）+ `fs.watch` 仅读追加字节，断开即释放 watcher；
   - **交互式 Git Diff 审阅与一键 Commit / Push / PR（`server/herdr/transport.js` + `hub.js`）**：2 秒每 `cwd` 缓存 `diffSummary`（`{ branch, changedCount, added, removed, pr }`）随 `herdr:frame` 实时推送；`POST /plugin/fleet/herdr/git` 支持 `commit`、`revert-file`、`push`、`create-pr` 与 `commit-push-pr`（严格 `execFile` + `shell: false` + 相对路径越界校验 + `confirmed: true` 二次确认 + `writePolicy` 403 守卫）；
   - **并行 Fleet Run 编排（`/plugin/fleet/herdr/runs`）**：支持创建 1–6 路带 Git Worktree 隔离的并行任务编排，提供 `broadcast` / `interrupt` / `archive` / `cleanup`（可选清理 Worktree）与 `DELETE /herdr/runs/:id`，并通过多路复用 SSE 事件 `herdr:runs` 实时推送各泳道进度、Diff、PR 与审批选项；
   - **实时运行态遥测（`GET /plugin/fleet/telemetry`）**：返回 `{ ok, acp: { pool, history, activeBindings }, herdr: { pushConnected, eventCount, activeWatchers, activeLeases, remoteEnabledCount, activeRuns } }`；
   - **严格零写入不变量**：`server/herdr/*` 绝不导入 ACP 模块或接触 DSH 会话/工作区存储（静态单测 + 运行时双重守卫）。

3. **单条多路复用 SSE 与 Linear × T3 Code × Cindy 商业级前端**：
   - **单连接多路复用**：`GET /plugin/fleet/stream?clientId=<id>` 统一推送 `acp:snapshot`、`acp:binding`、`herdr:state`、`herdr:frame`、`herdr:runs`，配合 `POST /plugin/fleet/watch` 动态切窗格，断连即归零租约；
   - **全局轻量 Toast 反馈系统（`client/store.js` + `client/main.js`）**：`store.toast(msg, tone, action?)` 经右下角独立 Portal 渲染（空队列严格 0 DOM，支持「打开会话」「打开 PR」「复制命令」一键直达），贯通引擎切换、并行编排启动/广播/清理、Git 提交/推送/建 PR 与热池释放；
   - **活跃引擎快捷浮层 & 侧栏引擎微标（`client/engine-bar.jsx`）**：点击顶栏 ACP 引擎徽章展开浮动 Popover（一键热切 `DSH 原生` 与带绿色 `热池` 指示的 ACP 引擎、紧凑执行模式切换、`重置外部线程`、`交接与分叉`、`导入历史`），同时在 `sidebar.session.row.leading` 仅对活跃 ACP 会话展示 12px 引擎图标——DSH 原生会话严格 0 DOM；
   - **Cindy Orca 并行 Fleet 编排看板（`client/runs-view.jsx` + `client/workbench.jsx`）**：
     - 左侧 Inbox 搜索栏下方内置极简分段切换 **`会话 | 编排 (N)`**；编排列表展示实时进度条 (`done/total`)、琥珀 `待确认` 计数、`+N -M` 变更徽标与 `+ 新建编排`；
     - 主任务板提供 3 套一键模板启动卡（`前后端并行 (2 路)` / `实现 + 独立验证 (2 路)` / `三路并发开发 (3 路)`）、运行态统计胶囊、全泳道内联广播栏、`全部中断`、两步确认 `清理`（含可选删除关联 Worktree 勾选框），以及响应式并行泳道卡片网格（`>= 980px` 双列，窄屏单列，卡片内联一键审批按钮、`WT` 分支与可点击 `PR #N` 徽标、`打开会话` 与右侧同步滑出 `看 Diff`）；
   - **T3 Code 三段式工作台 & 一键 Commit/Push/PR 审阅抽屉（`client/workbench.jsx` + `client/inspector.jsx`）**：
     - 左侧 Inbox 行内悬停快捷操作（聚焦、行内改名、两步确认关闭）、`WT` / 分支胶囊、`running` 绿点呼吸动效与 `needs-you` 琥珀强调点；
     - 右侧滑出抽屉顶栏在分支徽标旁渲染可点击 **`PR #N`**（`OPEN` 绿 / `DRAFT` 灰 / `MERGED` 紫），提供 `+N -M` 文件列表、两步确认逐文件 `还原`、`@@` 双栏行号差异视图，底部内联 `提交` 栏配 4 秒自动撤防的两步确认 **`Push`** 与 **`一键提交并建 PR` / `创建 PR`**；
   - **统一 `⌘K` 命令面板与多路并行编排启动器（`client/palette.jsx`）**：保留 5 视图顶栏，`新建 Agent` 内置 **`单个 Agent | 多路并行编排`** 切换，支持 3 套预设模板、1–6 路动态泳道编排（泳道名 + 引擎胶囊 + 专属指令）与默认开启的 Git Worktree 自动隔离；设置页内置 3 卡片运行态诊断与逐引擎探测；
   - 共注册 8 个精准宿主槽位，100% Light & Obsidian Dark DSH 语义 Token 继承，零 `backdrop-filter`、零原生 `<select>`、零 UI Emoji、零 `client/sdk.js` 外部裸 `fetch`/`EventSource`。

## 2. 工程底线与 v0.5.0 合流实测指标

| 指标 | 硬上限 / 目标 | v0.4.1 基线 | v0.5.0 合流实测 |
| --- | --- | --- | --- |
| 总源码量 (`server/` + `client/` + `shared/`) | **≤ 6,600 行** | 5,451 行（23 文件） | **6,534 行（25 文件）** |
| 后端源码量 (`server/`) | **≤ 4,400 行** | 3,644 行（12 文件） | **4,248 行（13 文件）**（`server/acp/` 2,088 · `server/herdr/` 1,619） |
| 前端源码量 (`client/`) | **≤ 2,150 行** | 1,607 行（9 文件） | **2,086 行（10 文件）** |
| `client.js` 打包体积 | **≤ 125 KB**（硬上限 256 KB） | 93,526 B | **119,802 B**（116.99 KiB，sha `7108de11`） |
| `client/styles.css` 体积 | **≤ 16.8 KB**（硬上限 18 KB） | 13,870 B | **16,720 B**（16.33 KiB） |
| 每页 SSE 连接数 | **1 条**多路复用 | 1 条 | **1 条**（`/plugin/fleet/stream`，含 `herdr:runs`） |
| 切引擎响应 (`DSH ↔ AGY`) | **< 5 ms** 乐观切换 | < 5 ms | **< 5 ms**（含热池状态标识） |
| 100 条 AGY 历史查询 | **< 10 ms** 热查 | < 2 ms | **< 2 ms** 热查 |
| 视觉与安全卫生 | 零 `backdrop-filter` / `<select>` / Emoji / 裸 `fetch` / `shell: false` | 通过 | **全部守卫通过 + 25/25 单测通过 + Light/Dark Obsidian 对比度校验** |

## 3. 源码结构（25 源文件 · 6,534 LOC）

```text
index.js                  DSH Host 入口（转发至 server/index.js）
client.js                 构建产物（119,802 B，唯一经典脚本工厂，exports: { inject, apply }）
README.md                 商业级产品文档（并行 Fleet 编排、一键 PR、安装、快捷键与基准）
scripts/build.mjs         确定性 Bun 打包器 + 体积 / Host Seed / JSX / CSS 守卫
server/ (4,248 LOC)
  config.js               DSH_HOME 隔离、原子持久化与损坏备份 (147 LOC)
  index.js                Auth 守卫、单连接多路复用 SSE、REST 路由与 /fleet-* 命令 (394 LOC)
  acp/ (2,088 LOC)        adapter.js (735), history.js (320), pool.js (297),
                          client.js (247), handoff.js (217), transcript-decoder.js (187), discovery.js (85)
  herdr/ (1,619 LOC)      transport.js (753), hub.js (445), runs.js (239), tailer.js (182)
client/ (2,086 LOC)
  main.js                 8 个宿主槽位、Toast Portal、上下文菜单、Cmd+K 快捷键、/fleet-* 路由 (125 LOC)
  sdk.js                  唯一 HTTP / 多路复用 SSE 客户端出口（含 herdr:runs 与 runs/git REST）(64 LOC)
  store.js                统一 useSyncExternalStore + runs/wbMode 状态 + 0ms 乐观切引擎 + Toast 队列 (136 LOC)
  icons.jsx               单路径 SVG、PrBadge、DSH MarkdownText 适配与共享原语 (98 LOC)
  engine-bar.jsx          Cindy 式 0ms 引擎菜单、顶栏活跃引擎浮层、侧栏 12px 引擎图标与双层模型桥 (250 LOC)
  workbench.jsx           T3 Code 三段式工作台：会话/编排模式切换、Inbox 快捷操作、离线引导卡与画布 (338 LOC)
  runs-view.jsx           Cindy Orca 并行 Fleet 编排看板：左侧 Run 轨道、模板引导、广播/清理、泳道卡片与内联审批 (255 LOC)
  inspector.jsx           右侧滑出抽屉：PR 状态胶囊、双栏行号 Diff、逐文件还原、Commit + 两步 Push/PR (241 LOC)
  palette.jsx             统一 ⌘K 5 视图命令面板：单 Agent / 多路并行编排启动器 + 运行态诊断 + 引擎探测 (463 LOC)
  styles.css              Light & Obsidian Dark 语义 Token 样式 (116 LOC / 16,720 B)
shared/ (200 LOC)         attention.js (123 LOC), approval-options.js (77 LOC)
test/                     acp-unified.test.mjs, herdr-push.test.mjs, herdr-runs-pr.test.mjs,
                          history-handoff.test.mjs, server-hygiene.test.mjs
```
