# dsh-fleet

**在 DSH（DeepSeek Harness）内原生编排与观测 Herdr、ACP 及外部 Bot 的 Agent 舰队。**

`dsh-fleet` 是 DSH 的多 Agent 协同与可观测性插件，将本机及远程 Herdr 工作区、标准 ACP Agent 与外部 Bot 统一接入 DSH 原生侧栏与独立指挥部，提供从监控大盘、拓扑结构、三栏工作台到原生会话桥接的完整闭环。

---

## 核心能力

- **原生 DSH 工作区聚合同步（Workspace Sync）**：将本机/远程 Herdr 与 ACP 会话自动同步进 DSH 原生侧栏工作区，点击即可在原生对话界面内无缝接管，支持在**连接管理**中一键隐藏/恢复工作区或单个会话。
- **模型菜单统一引擎切换**：在 DSH 原生对话模型选择器（`conversation.input.model.options`）与输入栏 Dock 快捷切换器内直接切换 `DSH 原生`、`ACP Agent`（Claude Code / Codex / OpenCode / DSH ACP 及 Cursor / Pi / Goose / Qwen / Kimi / Copilot 等扩展生态，支持同会话上下文续接）或 `Herdr 新开 Pane`，无需离开当前工作区。
- **真实 ACP（Agent Client Protocol）与外部 Bot SDK**：原生驱动标准 JSON-RPC ACP 子进程（会话复用、流式消息、结构化工具调用与权限审批），并提供对外 [`lib/sdk/bot-client.js`](lib/sdk/bot-client.js) 与 [`examples/demo-bot.mjs`](examples/demo-bot.mjs)。
- **60fps Ovis 真终端（PTY）**：基于 xterm.js 与本地 PTY Bridge 的低延迟交互终端，支持多 Shell 标签页、热切换保活与一键审批卡片，与对话流/Diff 视图同屏联动。
- **4 视角监控大盘（Monitor）**：集成「总览 / 性能与缓存 / 成本与效能 / 交付与追踪」4 个专业视角，涵盖活跃项目矩阵、多级 SWR 缓存与舱壁并发诊断、FinOps Token/Prompt Cache 瀑布图与 OpenTelemetry Turn 追踪。
- **多维拓扑中心（Topology）**：提供 2D 语义画布、Worktree 树、Tab 分屏蓝图、主机层级树 4 种镜头，支持 `⌘F` 快速定位浮窗与就地节点详情抽屉。
- **连接管理与引擎中心（Connections）**：统一管理本机 Herdr Daemon、远程主机通道、ACP 引擎探测、外部 Bots、Git/CI 工具链、工作区同步偏好与运行时缓存诊断。
- **写策略与安全护栏**：服务端强制 `read-only` / `dsh-only` / `all` 写策略；所有终端写入严格校验 `expectRevision`（409 自动刷新绝不盲重试）；高危操作强制二次确认；支持 `⌘K` 全局命令面板与统一审批收件箱。

---

## 设计原则与硬规则

1. **Herdr 是唯一真相源**：基于 `session.snapshot` + `events.subscribe` 驱动实时状态，绝不伪造离线成功态。
2. **构建必须 `development: false`**：宿主种子表提供 `react/jsx-runtime`（不提供 `jsx-dev-runtime`），由 `scripts/build.mjs` 与单测双重守卫。
3. **不透明实体表面与克制色板**：全站采用 Apple Light / Quartz Dark 实体面板（零 `backdrop-filter`，零紫色 chrome 污染），严禁使用 `state-done-*` token。
4. **按键使用加号和弦**：例如 `ctrl+c`、`shift+tab`，避免被终端按字面量发送。
5. **自动化发布与审美门禁**：内置 `release-verify.mjs` 静态/实时门禁与 `taste-gate.mjs` 真浏览器布局/碰撞/对比度/动效门禁。

---

## 安装

需要 DSH（`@deepseek-ai/dsh`）与 [herdr](https://github.com/yeisme/herdr)。

```bash
git clone https://github.com/yeisme/dsh-fleet.git
cd dsh-fleet
bun install
bun run build:client
```

在 DSH profile 中链接插件并加入 `cordis.patch.yml`：

```bash
cd ~/.dsh/profiles/web
bun add link:/path/to/dsh-fleet
```

```yaml
- insert:
    - id: fleet
      name: dsh-fleet
```

重启 DSH 生效。

---

## 开发与校验

首次克隆建议开启本地 Git 钩子（拦截 `client.js` 漂移、语法错误与个人路径/内网地址泄露）：

```bash
git config core.hooksPath .githooks
```

常用命令：

```bash
bun run build          # 构建 src/ -> dist/client.js
bun run build:client   # 构建并写回 client.js（宿主 HMR 自动热替换）
bun run dev            # 监听 src/ 自动增量构建
bun run check          # 校验确定性构建产物与 fixtures 同步
bun run test           # 运行全量单元测试与契约测试
bun run verify:release # 运行发布就绪静态门禁（可加 --live-port=3082 --protect-port=3081）
bun run verify:taste   # 运行真实浏览器审美与布局门禁（需指定测试端口）
```

---

## 仓库结构

```text
index.js             服务端插件入口（HTTP API、SSE 流、WS/PTY、工作区同步）
client.js            确定性构建的客户端产物（由 bun run build:client 生成）
lib/                 宿主侧运行时：herdr 协议、ACP、PTY、SWR 缓存、数据面、SQLite 记忆、Bot SDK
shared/              前后端共享契约（attention 模型、planet-kernel 等）
src/                 客户端源码：app/、bridge/、features/、fleet/、sdk/、state/、ui/、legacy/
scripts/             构建、fixture 生成、release-verify 与 taste-gate 门禁脚本
test/                单元测试、契约测试、变异测试与静态门禁测试
fixtures/            确定性离线演示与测试快照（由 scripts/gen-fixtures.mjs 生成）
docs/                接口与宿主设计文档（FLEET-API.md / FLEET-HOST.md / BOT-INTEGRATION.md）
examples/            外部 Bot 接入示例（demo-bot.mjs）
```

---

## 许可证

MIT
