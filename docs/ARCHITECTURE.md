# dsh-fleet v0.7.1 架构

在 DSH 对话里切换引擎时，宿主继续持有会话并选择模型。在外部 Agent 工作台里切换窗格、启动 Arena 竞速、发起只读 Judge 审查或回溯 Git 检查点时，所有操作共享一次宿主鉴权和一条复用 SSE 连接，且严格维持双轨零污染边界。完整协议字段、错误码与门禁见 [技术规格](SPEC.md)。

## 组件与数据流

```mermaid
flowchart LR
    UI["DSH Web / Desktop (EN/ZH + Receipt)"] --> SDK["client/sdk.js"]
    SDK -->|"REST + one SSE"| HTTP["DSH guard / server/index.js"]
    HTTP --> ACP["AcpRuntime"]
    ACP --> Host["DSH model adapter and agent registry"]
    ACP --> Pool["AcpProcessPool (rw and ::ro::)"]
    Pool -->|"stdio JSON-RPC"| Engines["AGY / Claude / Codex / OpenCode / Pi"]
    HTTP --> Runs["FleetRunManager (Arena + Radar)"]
    HTTP --> CP["CheckpointService (git write-tree)"]
    HTTP --> Judge["JudgeService (DI read-only)"]
    Judge -.->|"injected RO acquire"| Pool
    Runs --> WtEnv["worktree-env.js (.worktreeinclude / CoW / Hooks)"]
    Runs --> Hub["HerdrHub"]
    CP --> Hub
    Judge --> Hub
    HTTP --> Hub
    Hub --> Tail["TranscriptTailer"]
    Tail --> Decoder["shared/transcript-decoder.js"]
    ACP --> Decoder
    Hub --> Transport["Herdr transport (v22 / SSH / Git / IDE)"]
    Transport -->|"Unix socket / SSH"| Panes["Herdr daemon and panes"]
    Transport --> Repo["Git worktrees and gh"]
    HTTP --> Ops["Doctor / license verifier"]
    CLI["dsh-fleet CLI"] --> Ops
    CLI --> Profile["DSH profile manifest"]
    ACP --> Data["DSH_HOME/fleet-v2"]
    Runs --> Data
    CP --> Data
    Judge --> Data
    Ops --> Data
```

**严格 0 导入边界**：`server/index.js` 是唯一的跨轨道依赖注入与生命周期编排中心。`server/herdr/*` 全目录对 `server/acp/*` 保持 **0 导入**——纯只读 transcript 解码已迁移至 `shared/transcript-decoder.js`，跨模型 Judge 所需的只读 ACP 客户端通过 `server/index.js` 经由 `acquireReadOnlyClient` 闭包注入 `JudgeService`，运行在隔离的 `${presetId}::ro::${canonicalCwd}` 进程池中。Herdr 轨道对 DSH 会话库与工作区库保持 **0 写入**；只有用户显式调用 `POST /acp/import-herdr` 时，入口才将观察到的 frame 交给 ACP 在 DSH 中创建会话。

## 原地切换机制与架构边界

在 DSH 宿主中，LLM 提供方是一张由 `ctx.llm.registerAdapter(providers, adapter)` 维护的运行时字符串路由表，`dsh-fleet` 将每个已发现的 ACP 引擎注册为 `fleet-acp:<presetId>`（与原生 HTTP 提供方 `magpie` 共享相同的 `providerInfo / resolveModel / prepareCall / stream` 接口）。

- **为什么切换是毫秒级**：`switchEngine()` 仅在会话 `idle`、非 `subagent` 且 inbox 为空时同步调用 `agent.model.select()`（写内存 + 追加不进模型历史的 `model/selection` 事件，恢复优先级 `recorded > lastUsed > AgentOptions`）并落盘 binding；**不阻塞进程 spawn 或 JSON-RPC handshake**（推迟到下次请求并复用 4 进程 / 10 分钟 TTL 热池与 `catalog-cache.json`）。
- **状态交接与边界**：
  1. **12 KiB 增量交接有损**：跨引擎切出时经 `extractMessagesForDelta` + `buildSummaryContext(≤12 KiB)` 通过三态状态机（`idle / unknown / confirmed` + `pendingContext`）前置注入，不等于 KV/状态迁移；建议搭配跨工具共享项目记忆（`~/.pi/agent/project-memory/`）补齐结构化仓库事实。
  2. **跨引擎 `replayState` 不透传**：DSH 仅在同 adapter 实例同路由下透传 `replayState`，同引擎升降档请优先走 `setModel`。
  3. **并发与子代理边界**：`experimentalInPlaceSwitch` 对忙轮次或 `subagent` 会话返回 `409`；多路并行写与只读审查应走 Worktree Fleet Run 与 `::ro::` Judge 池。
  4. **辅助调用分流**：带 `options.purpose` 的标题/压缩请求始终回退原生模型，绝不污染 ACP 线程历史。

完整生态全景、Pi 能力映射与四 Profile 治理规范见 [生态方案合集](ECOSYSTEM-PLAYBOOK.md)。

## 从选中窗格到实时推送与审阅闭环

```mermaid
sequenceDiagram
    participant Tab as Fleet SDK
    participant API as Fleet HTTP
    participant Hub as HerdrHub
    participant Runs as FleetRunManager
    participant Daemon as Herdr daemon
    Tab->>API: GET stream with clientId
    API-->>Tab: acp:snapshot
    API->>Hub: getState
    API-->>Tab: herdr:state and herdr:runs
    API->>Hub: subscribe to updates
    Hub->>Daemon: events.subscribe
    Tab->>API: POST watch with clientId and uid
    API->>Hub: setClientWatch and readViewportFrame
    Hub->>Daemon: pane.read
    Daemon-->>Hub: screen and revision
    API-->>Tab: watch response with frame
    Daemon-->>Hub: pane event
    Hub-->>API: updated frame after 30ms coalescing
    API-->>Tab: herdr:frame for watched uid
    Runs-->>API: 15s collision/diff delta (herdr:runs)
    API-->>Tab: herdr:runs (collisions + scorecard)
    Tab->>API: POST watch with null uid
    API->>Hub: release this viewport
```

初始 frame 可能先从 SSE 到达，Store 先核对 UID 再渲染。左侧列表与任务板消费全局快照（`herdr:state` 与 `herdr:runs`），带屏幕内容的 `herdr:frame` 只发送给正在观察该 UID 的客户端。同一 UID 的多个观察者共享本地文件 watcher，最后一个租约释放后立即关闭。`FleetRunManager` 的 15 秒碰撞扫描定时器仅在存在活跃订阅者且存在未归档编排时运行，且仅在摘要或碰撞签名变化时推送 `herdr:runs`，零额外 HTTP 轮询。

## 模块图谱

下表反映 v0.7.0 合流基线（`7e49249`）及 v0.7.1 全球首发增量：

| 路径 | 职责 |
| --- | --- |
| `package.json`, `index.js`, `cordis.patch.yml`, `icon.svg` | 包入口、Host 元数据、服务端导出、Cordis bundle 注册与图标。 |
| `client.js` | 由 `scripts/build.mjs` 确定性构建的经典脚本；由 DSH ModuleLoader 注入 React 与宿主 seed 依赖。 |
| `bin/dsh-fleet.mjs` | npm bin 入口：`install`（含 `--dry-run`/`--uninstall` 与 `.bak-*` 备份）、`doctor`、`license`。 |
| `server/index.js`, `server/config.js` | 宿主鉴权守卫、HTTP/SSE 路由、DI 依赖注入、斜杠命令、资源清理；`DSH_HOME` 解析、原子 JSON 写入、损坏备份与 `trustedRepoHooks` 校验。 |
| `server/doctor.js`, `server/license.js` | 8 项只读本地诊断（含 `24,576 B` CSS 门禁）；离线 Ed25519 验签、授权归一化与 `0600` 持久化。 |
| `server/acp/adapter.js` | Host LLM adapter、原地引擎切换、会话创建、导入与分叉、旧会话只读兼容。 |
| `server/acp/client.js`, `server/acp/pool.js` | stdio JSON-RPC 客户端（支持硬只读 `readOnly` 沙箱：禁用 `fs/write_text_file`、拒收全部权限请求）；按 `preset::cwd` 与 `preset::ro::cwd` 隔离复用进程池与目录缓存。 |
| `server/acp/discovery.js`, `server/acp/history.js`, `server/acp/handoff.js` | 发现内置/自定义 ACP 适配器；按 mtime 索引历史；便携 JSON/Markdown 导出、12 KiB Delta 交接摘要与本机 AGY 派发。 |
| `shared/transcript-decoder.js` | 纯只读无副作用 transcript 解码器，由 `server/herdr/tailer.js`、`server/acp/history.js`、`server/acp/handoff.js` 共享，彻底闭合 Herdr 0-ACP 导入边界。 |
| `shared/attention.js`, `shared/approval-options.js` | 归类 Agent 注意状态、从屏幕解析审批选项。 |
| `server/herdr/hub.js`, `server/herdr/transport.js` | 状态与租约管理；本机 Herdr v22 socket 订阅、远端 SSH ControlMaster、Git/gh 操作、缓存变更文件列表（不改变 `diffSummary` 形态）、`onWorktreeReady` 回调与白名单 `openInIde`。 |
| `server/herdr/tailer.js` | 按会话身份增量读取 transcript（`realpathSync` 目录限制、O(delta) 字节尾随）。 |
| `server/herdr/worktree-env.js` | Worktree 零冲突隔离：`.worktreeinclude` 安全同步、`@cow:` macOS APFS CoW、确定性端口/Compose 注入（`.dsh-fleet.lane.env` + `info/exclude`）与 SHA-256 信任确认的 `.dsh-fleet.json` 钩子。 |
| `server/herdr/runs.js` | 1–6 路并行与 Best-of-N Arena 编排、15 s 文件租约碰撞雷达、并发 argv 验证（`verifyRun`）、`adopt-winner` 与安全清理。 |
| `server/herdr/checkpoints.js` | 零污染每轮 Git Checkpoints（临时 `GIT_INDEX_FILE` + `git write-tree`）、5 s / 500 文件 / 50 MiB 大仓熔断器与强制 `pre-rewind` 安全回溯。 |
| `server/herdr/judge.js` | 纯 DI 跨模型只读 Judge 审查官：自动选不同模型家族、64 KiB 优先级截断 Diff + 4 KiB 验证日志、结构化 JSON 解析与安全降级。 |
| `client/main.js`, `client/sdk.js`, `client/store.js` | 注册宿主槽位、快捷键与 Toast；集中全部 REST/SSE 调用（外部零 `fetch`/`EventSource`）；响应式 Store（含 `diffFocus` 与 `locale`）。 |
| `client/i18n.js` | 轻量 EN/ZH 双语字典（自动检测宿主/浏览器语言，支持 `⌘K → 设置` 即时切换）。 |
| `client/diff-highlight.js` | 超轻量零依赖词法高亮器与 Split Diff 行对齐构建器，纯 React 节点渲染（零 `dangerouslySetInnerHTML`）。 |
| `client/receipt-card.jsx` | 确定性 `840×440` Obsidian Dark SVG/PNG Run 战报生成器与预览弹窗（严格脱敏，零路径/代码/Prompt 泄露）。 |
| `client/engine-bar.jsx`, `client/palette.jsx` | 引擎/双层模型选择与切换提示；命令面板、Parallel/Arena 创建器、隔离开关、导入交接与设置/诊断/语言切换。 |
| `client/workbench.jsx`, `client/runs-view.jsx`, `client/inspector.jsx` | Inbox 与终端视口；任务板、碰撞雷达横幅、Arena 裁判表与战报入口；Diff/Judge/Timeline/Terminal 四标签抽屉、行内批注与 IDE 启动器。 |
| `client/icons.jsx`, `client/styles.css` | 单路径 SVG 图标与共享原语；Light / Obsidian Dark 双主题与语法着色 Token（零 `backdrop-filter` / `<select>` / UI emoji）。 |
| `scripts/build.mjs`, `scripts/gen-license.mjs`, `scripts/release-check.mjs` | 确定性前端构建与新鲜度守卫；离线发证工具；5 项发布门禁（含 `shared/transcript-decoder.js` 与 `README.zh-CN.md` 打包校验）。 |
| `.github/workflows/deploy-pages.yml`, `.github/workflows/release.yml` | GitHub Pages 静态沙盒自动部署；`v*.*.*` Tag 驱动的测试、tarball、SHA256 与 GitHub Release 自动发布流水线。 |
| `site/`, `docs/`, `README.md`, `README.zh-CN.md`, `CHANGELOG.md` | 独立 30 秒交互演练沙盒（不进 npm 包）；中英文 README、权威规格、架构、部署与变更日志。 |
| `test/*.test.mjs` | 全量自动化测试：`acp-unified`、`history-handoff`、`herdr-push`、`herdr-runs-pr`、`v07-isolation-judge-rewind`、`v071-i18n-receipt`、`cli-doctor-license`、`server-hygiene`。 |

## 存储与故障边界

| 状态所有者 | 数据文件与恢复机制 |
| --- | --- |
| DSH 宿主 | 持有原生会话日志与活跃模型。Fleet 仅经宿主 API 创建/恢复/切换；Herdr 轨道无任何会话写入接口。 |
| Fleet 配置与绑定 | `<dataDir>/config.json`（策略、SSH、自定义 ACP、`trustedRepoHooks` SHA-256 映射）、`shared-sessions.json`、`bindings.json`（旧版只读）。全部采用原子写与 fail-closed 损坏备份。 |
| ACP 运行态 | `<dataDir>/catalog-cache.json`、`acp-capabilities.json`。交互与只读（`::ro::`）子进程池、历史索引与 200 条操作回执常驻内存。 |
| Herdr 编排与隔离 | `<dataDir>/fleet-runs.json` 保存编排、隔离配置与验证结果；各 Worktree 根目录按需写入 `0600` `.dsh-fleet.lane.env` 并登记至 Git `info/exclude`（不污染 `git status`）。 |
| Checkpoints 与 Judge | `<dataDir>/checkpoints.json`（每 UID FIFO 20 条，最多 100 UID）与 `<dataDir>/judge-reviews.json`（每 UID 10 条，最多 100 UID），均原子写 + fail-closed 读；检查点树对象存放在 Git 对象库，若被 GC 回收则 Rewind 返回 410 并中止。 |
| 离线商业授权 | `<dataDir>/license.json` 以 `0600` 原子保存；`DSH_FLEET_LICENSE_KEY` 优先级高于文件；缺失或到期自动回退 Community。 |

## 实测基线与 v0.7 工程预算

| 项目 | 已记录实测基线 | v0.7.x 工程预算与门禁 |
| --- | --- | --- |
| `client.js` | v0.7.0 `7e49249` 为 **165,409 B**（SHA-256 前缀 `5aaa29a0`）；当前 ACP session-sync build 为 **192,000 B**（SHA-256 前缀 `2283c557`） | 软预算 **≤ 192,000 B**，构建硬上限 `256,000 B` |
| `client/styles.css` | 当前构建 **24,542 B**；v0.7.0 `7e49249` 为 **22,552 B** | **≤ 24,576 B**，零 `backdrop-filter` |
| 核心源码 LOC | 当前工作树共 **9,102 行**（`bin` 130、`server` 5,852、`client` 2,733、`shared` 387） | `bin + server + client + shared` **≤ 9,800 行** |
| Herdr 模块隔离 | `server/herdr/*` 对 `server/acp/*` **0 导入**，对 DSH 会话库 **0 写入** | 每次 `bun run test` 由 `test/server-hygiene.test.mjs` 强制门禁 |
| 乐观引擎切换 | `a4e08be` 记录 DSH ↔ AGY **4.9 ms** | 切换选择路径本身；首字响应独立计时 |
| 历史查询 | `a4e08be` 记录 100 条 AGY 会话 **冷查 3.79 ms，热查 1.51 ms** | 保留 mtime 索引快路径；实时列举按需触发（`live=1`） |
| 连接与租约 | 每标签页 **1** 条复用 SSE，最多 **1** 个 viewport 租约 | 切换、重连并关闭后 `activeViewports` 严格归零 |

在任意提交运行 `bun run check` 可复核 `client.js` 字节数与 SHA-256 摘要，运行 `bun run test` 与 `bun run release:check` 可复核全量体积、卫生与打包门禁。完整验收条件见 [验证矩阵](SPEC.md#verification-gate-matrix)。
