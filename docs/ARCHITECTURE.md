# dsh-fleet v0.4.0 架构规范

## 1. 产品定位（统一 ACP 内核 · 推送驱动 Herdr · T3 Code × Cindy 极简双面）

1. **统一原生 ACP 轨道（`AcpRuntime` + `AcpProcessPool` + `HistoryIndex`）**：
   - 彻底删除旧自定义 `fleet-acp` 假 Agent（`bridge.js` + `llm-adapter.js`），全部收口至 DSH 官方 **`ctx.llm.registerAdapter` + `ctx.agents.create`**（`server/acp/adapter.js`），保留 ~20 行只读兼容垫片平滑承接历史 `fleet-acp-*` 会话；
   - 内置四大 ACP 引擎：**Antigravity (`agy acp`)**、**Claude Code ACP**、**Codex ACP**、**OpenCode ACP** 及用户自定义 ACP 命令（显式排除 `dsh acp` 自递归，全部 `shell: false`）；
   - **按需常驻进程池 + 目录缓存（`server/acp/pool.js`）**：按 `${presetId}::${canonicalCwd}` 复用常驻子进程（上限 4 个、闲置 10 分钟回收），目录持久化至 `catalog-cache.json`；支持 **Cindy 式 `< 5ms` 乐观引擎热切**（`DSH 原生 ↔ AGY ↔ Codex ↔ Claude ↔ OpenCode`），冷缓存时异步后台预热并推送双层模型（`baseModels` + 按模型裁剪的 `thought_level`）与 `modes`；
   - 严格暴露 `LlmResolvedModelInfo`（`context: { contextWindow: 200_000 }`, `defaultMaxTokens: 16_384`, `inputModalities: ['text', 'image']`）、`maxAttempts: 1`、隔离 `purpose`（`session-title`/`compaction`）辅助调用、绝不污染全局默认模型、权限审批严格桥接 DSH `ctx.approval`（`allow_once` 优先）；
   - **mtime 增量内存历史索引（`server/acp/history.js`）**：后台低优先级预热 AGY（真实 `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC` 解码）/ Claude / Codex 本地记录，热查询 `< 2ms`，显式 `live=1` 合并 ACP `session/list`；
   - **便携交接与分叉（`server/acp/handoff.js`）**：12 KiB Handoff 摘要、Delta `pending → unknown → confirmed` 纠偏、便携 JSON (`dsh-fleet-chat.v1`) / Markdown 导出与 2 MiB 安全上传导入、复用进程池的官方 `agy acp` 本机交接、以及无冲突斜杠命令 `/fleet-import`、`/fleet-handoff`、`/fleet-engine`（绝不覆盖宿主 `/export`）。

2. **推送驱动外部 Agent 轨道（`HerdrHub` + `TranscriptTailer` + 统一 `transport.js`）**：
   - **事件推送取代轮询（`server/herdr/hub.js`）**：通过单条常驻本机 Unix Socket 订阅 Herdr v22 原生 `events.subscribe`（兼容严格 `pane_id` 校验与 30ms 突发合并），远程 SSH 主机仅在启用且有前端连接时低频同步（禁用主机绝不回退本机）；
   - **字节偏移增量尾读（`server/herdr/tailer.js`）**：强身份绑定（`realpathSync` 限定 `~/.claude|~/.codex|~/.gemini|~/.pi`，零 `cwd+mtime` 猜测）+ `fs.watch` 仅读取追加字节，截断自动重置，断开即释放 watcher；
   - **统一本机/SSH 协议层（`server/herdr/transport.js`）**：合一本机 Socket 与 SSH ControlMaster，共享参数校验、原子 pre-await 双桶限流（14 req/s 按键 vs 2 req/s 指令 + 409 回滚）、`expectRevision` 409 冲突保护、`close-pane` 强制 `confirmed: true`、Git Diff（含 `--cached` 回退）与 Herdr 6 项集成自检/一键安装；
   - **严格零写入不变量**：`server/herdr/*` 绝不导入 ACP 模块或接触 DSH 会话/工作区存储（静态单测 + 运行时双重守卫）。

3. **单条多路复用 SSE 与 T3 Code × Cindy 极净界面**：
   - **单连接多路复用**：`GET /plugin/fleet/stream?clientId=<id>` 统一推送 `acp:snapshot`、`acp:binding`、`herdr:state`、`herdr:frame`（仅推给正在观看该 `uid` 的客户端），配合 `POST /plugin/fleet/watch` 动态切窗格，断连立即释放租约（`activeViewports` 严格归 `0`）；
   - **T3 Code 三段式外部 Agent 工作台**：左侧可折叠工作区/Worktree 分组 Inbox（支持 `↑`/`↓` 键盘导航与 `:focus-visible`）+ 中央智能单模画布（已绑定展示居中原生对话流与一体式圆角底部输入框；未绑定直接展示独立深色 `#111318` 终端画面与无遮挡接管条，零底部输入框）+ 右侧按需滑出 `Diff` / `终端` 审阅抽屉（1280×800 自适应零重叠，关闭时 0 DOM）；
   - **统一 `⌘K` 命令面板（`client/palette.jsx`）**：一处收口 `快速跳转`、`导入历史`、`交接分叉`、`新建 Agent / Worktree`、`设置（含 2 列 6 项 Herdr 集成自检）` 5 大视图，`Esc` 即关、关闭时 0 DOM，完整注册 DSH 快捷键规范并提供 Web 端 `Cmd+K`/`Ctrl+K` 捕获级兜底；
   - 仅保留 6 个精准宿主槽位（移除 `@deepseek-ai/dsh-client-resources` 依赖），DSH 原生会话顶栏/底部严格 0 DOM，100% Light & Dark 语义 Token 继承。

## 2. 工程底线与 v0.4.0 实测指标

| 指标 | 硬上限 / 目标 | v0.3.1 基线 | v0.4.0 实测 |
| --- | --- | --- | --- |
| 总代码量 (`server/` + `client/` + `shared/`) | **≤ 6,000 行**（净删 ≥ 50%） | 11,984 行（37 文件） | **4,906 行（23 文件，-59.1%）** |
| 前端源码量 (`client/`) | **≤ 2,000 行** | 4,873 行（21 文件） | **1,226 行（9 文件，-74.8%）** |
| `client.js` 打包体积 | **≤ 256,000 B**（目标 ≤ 85 KB） | 117,741 B | **71,764 B**（70.08 KiB，sha `60014a9a`） |
| `client/styles.css` 体积 | **≤ 18,432 B**（目标 ≤ 12 KB） | 18,432 B | **10,241 B**（10.00 KiB） |
| 每页 SSE 连接数 | **1 条**多路复用 | 4 条 | **1 条**（`/plugin/fleet/stream`） |
| 切引擎响应 (`DSH ↔ AGY`) | **< 5 ms** 乐观切换 | 3,000–5,000 ms | **4.9 ms**（后台异步预热目录） |
| 100 条 AGY 历史查询 | **< 10 ms** 热查 | 400–2,000 ms | **3.79 ms 冷 / 1.51 ms 热** |
| 视觉与安全卫生 | 零 `backdrop-filter` / `<select>` / 裸 `fetch` / `shell: false` | 通过 | **21/21 单测全绿 + 3082 实机终验通过** |
| 生产隔离 | 仅测 `3082`（`~/.dsh-test`），绝不触碰 `3081` | 已隔离 | **已验证（`3081` PID `22009` 全程未中断）** |

## 3. 目录结构（23 个源码文件 · 4,906 LOC）

```text
index.js                  DSH Host 入口（转发至 server/index.js）
client.js                 构建产物（71,764 B，唯一经典脚本工厂，exports: { inject, apply }）
scripts/build.mjs         确定性 Bun 打包器 + 体积 / Host Seed / JSX / CSS 守卫
server/ (3,480 LOC)
  index.js                单条多路复用 SSE (/plugin/fleet/stream) + REST + /fleet-* 命令 (349 LOC)
  config.js               原子落盘 fail-closed config / bindings (147 LOC)
  acp/ (1,999 LOC)        adapter.js, pool.js, client.js, history.js, handoff.js,
                          transcript-decoder.js, discovery.js
  herdr/ (985 LOC)        hub.js, tailer.js, transport.js（严格零写入 DSH）
client/ (1,226 LOC)
  main.js                 6 个宿主槽位、上下文菜单、Cmd+K 快捷键、/fleet-* 路由 (101 LOC)
  sdk.js                  唯一 HTTP / 多路复用 SSE 客户端出口 (60 LOC)
  store.js                统一 useSyncExternalStore + 0ms 乐观状态 (99 LOC)
  icons.jsx               单路径 SVG、DSH MarkdownText 适配与共享原语 (79 LOC)
  engine-bar.jsx          Cindy 式 0ms 引擎菜单 + modelDirectories 双层模型桥 (170 LOC)
  workbench.jsx           T3 Code 三段式工作台：左 Inbox + 中央单模画布 + 圆角输入框 (233 LOC)
  inspector.jsx           右侧按需滑出 Diff / 深色终端抽屉 + 纯 JS ANSI SGR 渲染 (101 LOC)
  palette.jsx             统一 ⌘K 5 视图命令面板 (304 LOC)
  styles.css              Light / Dark DSH 语义 Token 样式 (79 LOC / 10,241 B)
shared/ (200 LOC)         attention.js (123 LOC), approval-options.js (77 LOC)
test/                     4 组精简高覆盖门禁（21/21 PASS）：
                          acp-unified.test.mjs, herdr-push.test.mjs,
                          history-handoff.test.mjs, server-hygiene.test.mjs
```
