# dsh-fleet v0.6.0 架构

在 DSH 对话里切换引擎时，宿主继续持有会话并选择模型。在外部 Agent 工作台里切换窗格时，浏览器只更换 Herdr 观察租约。两条路径共享一次宿主鉴权和一条 SSE 连接，各自拥有独立的状态与写入边界。消息格式和错误处理见 [技术规格](SPEC.md)。

## 组件与数据流

```mermaid
flowchart LR
    UI["DSH Web / Desktop"] --> SDK["client/sdk.js"]
    SDK -->|"REST + one SSE"| HTTP["DSH guard / server/index.js"]
    HTTP --> ACP["AcpRuntime"]
    ACP --> Host["DSH model adapter and agent registry"]
    ACP --> Pool["AcpProcessPool"]
    Pool -->|"stdio JSON-RPC"| Engines["AGY / Claude / Codex / OpenCode"]
    HTTP --> Runs["FleetRunManager"]
    Runs --> Hub["HerdrHub"]
    HTTP --> Hub
    Hub --> Tail["TranscriptTailer"]
    Hub --> Transport["Herdr transport"]
    Transport -->|"Unix socket / SSH"| Panes["Herdr daemon and panes"]
    Transport --> Repo["Git checkout and gh"]
    HTTP --> Ops["Doctor / license verifier"]
    CLI["dsh-fleet CLI"] --> Ops
    CLI --> Profile["DSH profile manifest"]
    ACP --> Data["DSH_HOME/fleet-v2"]
    Runs --> Data
    Ops --> Data
```

`server/index.js` 负责连接鉴权、JSON/SSE 封装、观察者生命周期及跨轨道的显式导入。Herdr 只读 DSH 会话边界对运行态生效。外部窗格、Git checkout 和 Fleet 自身的 `fleet-runs.json` 都有明确的写操作。只有用户调用 `/acp/import-herdr`，入口才把当前 frame 交给 ACP 在 DSH 创建会话。

## 从选中窗格到收到更新

```mermaid
sequenceDiagram
    participant Tab as Fleet SDK
    participant API as Fleet HTTP
    participant Hub as HerdrHub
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
    Hub-->>API: updated frame after coalescing
    API-->>Tab: herdr:frame for watched uid
    Tab->>API: POST watch with null uid
    API->>Hub: release this viewport
```

初始 frame 也可能先从 SSE 到达。Store 先核对 UID 再渲染。左侧列表与看板消费全局快照，带屏幕内容的 frame 只发给选中该窗格的客户端。同一 UID 的多个观察者共享本地文件 watcher，最后一个租约释放后关闭 watcher。连接中断后 SDK 重新取快照、登记当前 watch。服务端不会重放断线期间的事件。

宿主的模型选择器读取 ACP 的两层模型目录。切引擎时先乐观更新 UI，经服务端验证后落到当前 agent 的 `model.select`；失败则恢复旧 binding。外部引擎冷启动和首个模型回复有各自的延迟。多个引擎会话可以复用同一个进程，具体线程仍按 DSH 会话和引擎映射。Delta 的未知投递由用户核对。

## 模块图谱

下表以 `5e61ddd` 为运行时基线。「v0.6」标识本次发行合约新增的交付物；CLI、doctor、license 与发行检查的实现见 `5fcd4f1`。

| 路径 | 职责 |
| --- | --- |
| `package.json`, `index.js`, `cordis.patch.yml`, `icon.svg` | 包入口与 Host 元数据、服务端转发、Cordis bundle 注册、图标。 |
| `client.js` | 确定性构建的经典脚本；由 DSH ModuleLoader 提供 React 和宿主依赖。 |
| `bin/dsh-fleet.mjs`（v0.6） | npm bin 入口。安装修改指定 profile，doctor 和 license 复用服务端逻辑。 |
| `server/index.js`, `server/config.js` | HTTP/SSE 路由、斜杠命令、资源释放；home 解析、原子 JSON 和损坏备份。 |
| `server/doctor.js`, `server/license.js`（v0.6） | 八项本地诊断；离线 Ed25519 验签、授权状态归一化及持久化。 |
| `server/acp/adapter.js` | Host LLM adapter、会话创建、导入与分叉、切换和旧会话只读兼容。 |
| `server/acp/client.js` | 子进程 stdio JSON-RPC、权限请求、会话更新、取消与超时。 |
| `server/acp/discovery.js`, `server/acp/pool.js` | 查找内置和自定义执行文件；探测能力、复用进程、恢复线程及缓存模型目录。 |
| `server/acp/history.js`, `server/acp/transcript-decoder.js`, `server/acp/handoff.js` | 索引 AGY/Claude/Codex 历史、解码 transcript；生成便携 JSON/Markdown、交接摘要和 AGY 回执。 |
| `server/herdr/hub.js`, `server/herdr/transport.js` | 维持状态与租约；本机 v22 socket 订阅、远端 SSH、Git/gh、integration 和 pane RPC。 |
| `server/herdr/tailer.js`, `server/herdr/runs.js` | 按身份增量读取 transcript；保存 run、创建 1–6 路工作区、逐路报告与清理。 |
| `client/main.js`, `client/sdk.js`, `client/store.js` | 注册宿主槽位、快捷键、上下文菜单与 Toast；集中 HTTP/SSE、重连及可订阅的 UI 状态。 |
| `client/engine-bar.jsx`, `client/palette.jsx` | 引擎/模型选择、会话徽标、切换提示；搜索、导入、交接、新建和设置。 |
| `client/workbench.jsx`, `client/runs-view.jsx`, `client/inspector.jsx` | Inbox、聊天/终端视口、并行泳道与审批、Git diff/PR 侧栏。 |
| `client/icons.jsx`, `client/styles.css` | 图标和共享 UI 原语、宿主 Markdown 渲染适配、Light/Obsidian Dark 样式。 |
| `shared/attention.js`, `shared/approval-options.js` | 归类 Agent 注意状态、从屏幕解释审批选项。 |
| `scripts/build.mjs` | Bun 打包、宿主 seed 白名单、JSX 与大小守卫、产物新鲜度检查。 |
| `scripts/gen-license.mjs`, `scripts/release-check.mjs`（v0.6） | 卖方离线发证工具；检查发行包、测试、CLI 版本与隔离诊断。 |
| `site/`（v0.6） | 独立静态站与 `assets/` 真机截图，单独提供源码预览。 |
| `docs/`, `README.md`, `CHANGELOG.md` | 产品入口、接口规格、架构、运维与版本记录。 |
| `test/acp-unified.test.mjs`, `test/history-handoff.test.mjs` | 宿主 adapter、进程池、双层模型、Delta、历史、导入导出与派发。 |
| `test/herdr-push.test.mjs`, `test/herdr-runs-pr.test.mjs`, `test/server-hygiene.test.mjs` | 订阅、输入、工作树与 Git 路径、认证、租约、bundle 与静态隔离守卫。 |
| `test/cli-doctor-license.test.mjs`（v0.6） | 检查签发和验签、授权文件权限、安装备份、卸载与八项诊断。 |

## 存储与故障边界

| 状态所有者 | 数据与恢复 |
| --- | --- |
| DSH 宿主 | Agent 持有当前模型与会话日志。Fleet 经宿主 API 创建、恢复和选择，Herdr 观察者没有会话写入接口。 |
| Fleet dataDir | `config.json` 保存策略、SSH 与自定义引擎；`shared-sessions.json` 保存原生绑定，`bindings.json` 提供旧版只读记录。 |
| ACP | `catalog-cache.json` 保存模型目录，`acp-capabilities.json` 保存探测结果。实际进程、活动连接、历史索引与操作回执在内存中。目录命中不代表进程在线。 |
| Herdr | `fleet-runs.json` 保存编排和外部 ID。实时状态由 daemon 提供；diff/PR 和审批取决于可用的缓存或 frame。重启后可见的 run 可能有离线泳道。 |
| Commercial | `license.json` 以 `0600` 原子保存。读取时校验签名和时间。缺失或到期时回到 Community。 |

本机 push 合并窗口为 30 ms。远端启用且存在订阅时按 4 s 同步状态，远端观察租约按 2 s 刷新 frame。输入前的 revision 快照能拒绝已过期的画面，用户收到 409 后应重新观察再作决定。原子 JSON 替换和 Git/Herdr 的多步骤操作具有不同的失败边界，后者需要检查逐步回执。

## 实测基线与发行预算

| 项目 | 已记录或可复核的基线 | v0.6 验收 |
| --- | --- | --- |
| `client.js` | `5e61ddd` 为 **120,139 B**，SHA-256 前缀 `c8f4e5fa` | ≤ 140,000 B，构建硬上限 256,000 B |
| `client/styles.css` | `5e61ddd` 为 **16,753 B** | 目标 ≤ 18,000 B，硬上限 18,432 B |
| 核心源码 | `5e61ddd` 共 **6,546 行**，其中 server 4,253、client 2,093、shared 200 | 加入 bin 后总量 ≤ 7,800 行 |
| 乐观引擎切换 | `a4e08be` 记录 DSH ↔ AGY **4.9 ms** | 核对绑定响应和冷目录后台回填 |
| 历史查询 | `a4e08be` 记录 100 条 AGY 会话 **冷查 3.79 ms，热查 1.51 ms** | 保留同样本的冷热测量 |
| 连接生命周期 | 每个已连接客户端 1 条复用流，每个客户端最多 1 个 viewport 租约 | 切换、重连并关闭后回到初始租约数 |

在对应 revision 运行 `bun run check` 可复核 bundle 字节及摘要，`wc -c client/styles.css` 可复核 CSS。耗时引用历史基准，发布候选版需单独记录实测值。其余工程门槛见 [验证矩阵](SPEC.md#verification-gate-matrix)。
