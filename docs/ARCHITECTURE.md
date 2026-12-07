# dsh-fleet v0.4.1 架构规范

## 1. 产品定位（统一 ACP 内核 · 推送驱动 Herdr · Linear × T3 Code × Cindy 商业级体验）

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
   - **交互式 Git Diff 审阅与提交（`server/herdr/transport.js` + `hub.js`）**：2 秒每 `cwd` 缓存 `diffSummary`（`{ branch, changedCount, added, removed }`）随 `herdr:frame` 实时推送；`POST /plugin/fleet/herdr/git` 支持 `commit` 与 `revert-file`（严格 `execFile('git', ...)` + `shell: false` + 相对路径越界校验 + `confirmed: true` 二次确认 + `writePolicy` 403 守卫）；
   - **实时运行态遥测（`GET /plugin/fleet/telemetry`）**：返回 `{ ok, acp: { pool, history, activeBindings }, herdr: { pushConnected, eventCount, activeWatchers, activeLeases, remoteEnabledCount } }`；
   - **严格零写入不变量**：`server/herdr/*` 绝不导入 ACP 模块或接触 DSH 会话/工作区存储（静态单测 + 运行时双重守卫）。

3. **单条多路复用 SSE 与 Linear × T3 Code × Cindy 商业级前端**：
   - **单连接多路复用**：`GET /plugin/fleet/stream?clientId=<id>` 统一推送 `acp:snapshot`、`acp:binding`、`herdr:state`、`herdr:frame`，配合 `POST /plugin/fleet/watch` 动态切窗格，断连即归零租约；
   - **全局轻量 Toast 反馈系统（`client/store.js` + `client/main.js`）**：`store.toast(msg, tone, action?)` 经右下角独立 Portal 渲染（空队列严格 0 DOM，2.8s 自动消失，支持「打开会话」「复制命令」一键直达），贯通引擎切换、交接复制、AGY 派发、Git 提交/还原、Herdr 导入、集成安装与热池释放；
   - **活跃引擎快捷浮层 & 侧栏引擎微标（`client/engine-bar.jsx`）**：点击顶栏 ACP 引擎徽章展开浮动 Popover（一键热切 `DSH 原生` 与带绿色 `热池` 指示的 ACP 引擎、紧凑执行模式切换、`重置外部线程`、`交接与分叉`、`导入历史`），同时在 `sidebar.session.row.leading` 仅对活跃 ACP 会话展示 12px 引擎图标——DSH 原生会话严格 0 DOM；
   - **T3 Code 三段式工作台 & 双栏 Diff 审阅提交（`client/workbench.jsx` + `client/inspector.jsx`）**：
     - 左侧 Inbox 行内悬停快捷操作（聚焦、行内改名、两步确认关闭）、`WT` / 分支胶囊、`running` 绿点呼吸动效与 `needs-you` 琥珀强调点；
     - 离线/首次使用展示商业级引导卡片（价值主张、可一键复制的 Herdr 检测命令、`重新连接` + `打开设置 ⌘K`）；
     - 顶栏 `Diff` 按钮实时显示 `Diff · N` 强调胶囊；右侧滑出抽屉提供 `+N -M` 文件列表、一键复制路径、两步确认逐文件 `还原`、`@@` 双栏行号（`old | new`）代码差异视图与底部内联 `Git Commit` 提交栏；
   - **统一 `⌘K` 命令面板与实时诊断（`client/palette.jsx`）**：设置页顶部内置 3 卡片 **系统运行态** 面板（`Herdr 推送`、`ACP 热进程池` 含一键 `释放`、`历史内存索引 <2ms`）及逐引擎一键 `探测` 按钮；
   - 共注册 8 个精准宿主槽位，100% Light & Dark DSH 语义 Token 继承，零 `backdrop-filter`、零原生 `<select>`、零 UI Emoji、零 `client/sdk.js` 外部裸 `fetch`/`EventSource`。

## 2. 工程底线与 v0.4.1 实测指标

| 指标 | 硬上限 / 目标 | v0.4.0 基线 | v0.4.1 实测 |
| --- | --- | --- | --- |
| 总代码量 (`server/` + `client/` + `shared/`) | **≤ 6,000 行** | 4,906 行 | **5,567 行**（`server/` 3,760 + `client/` 1,607 + `shared/` 200） |
| 服务端源码量 (`server/`) | **≤ 3,800 行** | 3,480 行 | **3,760 行（12 文件）** |
| 前端源码量 (`client/`) | **≤ 1,750 行** | 1,226 行 | **1,607 行（9 文件）** |
| `client.js` 打包体积 | **≤ 95 KB**（硬上限 256 KB） | 71,764 B | **93,526 B**（91.33 KiB，sha `4c165bac`） |
| `client/styles.css` 体积 | **≤ 14.5 KB**（硬上限 18 KB） | 10,241 B | **13,870 B**（13.54 KiB） |
| 每页 SSE 连接数 | **1 条**多路复用 | 1 条 | **1 条**（`/plugin/fleet/stream`） |
| 切引擎响应 (`DSH ↔ AGY`) | **< 5 ms** 乐观切换 | 4.9 ms | **< 5 ms**（含热池状态标识） |
| 100 条 AGY 历史查询 | **< 10 ms** 热查 | 1.51 ms 热 | **< 2 ms** 热查 |
| 视觉与安全卫生 | 零 `backdrop-filter` / `<select>` / Emoji / 裸 `fetch` / `shell: false` | 通过 | **全部守卫通过 + `npm pack` 含 `README.md`** |

## 3. 目录结构（23 个源码文件）

```text
index.js                  DSH Host 入口（转发至 server/index.js）
client.js                 构建产物（93,526 B，唯一经典脚本工厂，exports: { inject, apply }）
README.md                 商业级产品文档（安装、快捷键、基准、安全与架构说明）
scripts/build.mjs         确定性 Bun 打包器 + 体积 / Host Seed / JSX / CSS 守卫
server/ (3,760 LOC)
  index.js                单条多路复用 SSE (/plugin/fleet/stream) + REST + /telemetry + /herdr/git + /fleet-* 命令 (361 LOC)
  config.js               原子落盘 fail-closed config / bindings (147 LOC)
  acp/ (2,088 LOC)        adapter.js (735), history.js (320), pool.js (297), client.js (247),
                          handoff.js (217), transcript-decoder.js (187), discovery.js (85)
  herdr/ (1,164 LOC)      transport.js (559), hub.js (423), tailer.js (182)（严格零写入 DSH）
client/ (1,607 LOC)
  main.js                 8 个宿主槽位、Toast Portal、上下文菜单、Cmd+K 快捷键、/fleet-* 路由 (125 LOC)
  sdk.js                  唯一 HTTP / 多路复用 SSE 客户端出口 (61 LOC)
  store.js                统一 useSyncExternalStore + 0ms 乐观状态 + Toast 队列 (116 LOC)
  icons.jsx               单路径 SVG、DSH MarkdownText 适配与共享原语 (82 LOC)
  engine-bar.jsx          Cindy 式 0ms 引擎菜单、顶栏活跃引擎浮层、侧栏 12px 引擎图标与双层模型桥 (250 LOC)
  workbench.jsx           T3 Code 三段式工作台：Inbox 悬停快捷操作、离线引导卡、实时 Diff 胶囊与圆角输入框 (310 LOC)
  inspector.jsx           右侧滑出抽屉：双栏行号 Diff、逐文件两步还原、底部 Git Commit 栏与 ANSI SGR 渲染 (187 LOC)
  palette.jsx             统一 ⌘K 5 视图命令面板 + 系统运行态 3 卡片诊断 + 热池释放 + 逐引擎探测 (373 LOC)
  styles.css              Light / Dark DSH 语义 Token 样式 (103 LOC / 13,870 B)
shared/ (200 LOC)         attention.js (123 LOC), approval-options.js (77 LOC)
test/                     acp-unified.test.mjs, herdr-push.test.mjs,
                          history-handoff.test.mjs, server-hygiene.test.mjs
```
