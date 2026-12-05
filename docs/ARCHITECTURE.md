# dsh-fleet v0.3.1 架构规范

## 1. 产品定位（两大轨道，边界清晰）

1. **原生 ACP & 共享会话轨道（Zed 对齐 + 官方 `ctx.llm.registerAdapter` 原地热切）**：
   - 内置四大 ACP 引擎：**Antigravity (`agy acp`)**、**Claude Code ACP**、**Codex ACP**、**OpenCode ACP** 及用户自定义 ACP 命令（显式排除 `dsh acp` 自递归）；
   - 完整支持 AGY 双层模型（`baseModels` + 按模型裁剪的 `thought_level`）与多模式切换（`default / accept-edits / auto / plan`）；
   - **单会话原地双向热切（M6）**：通过 DSH 官方 `ctx.llm.registerAdapter`（`server/acp/llm-adapter.js`）为普通宿主会话提供 `DSH 原生 ↔ AGY ↔ Codex ↔ Claude ↔ OpenCode` 原地切换，保留 DSH `ReactLoopAgent` 全部回合/中断/V4 持久化语义、隔离 `title/summary` 辅助调用、零污染全局默认模型；
   - **显式分叉、便携导入导出与本机 AGY 交接（M5）**：一键带上下文分叉到任意已安装引擎、便携 JSON (`dsh-fleet-chat.v1`) / Markdown 导出与 2 MiB 安全上传导入、通过官方 `agy acp` 通道发送交接包到本机 AGY、以及无冲突斜杠命令 `/fleet-import`、`/fleet-handoff`、`/fleet-engine`（绝不覆盖宿主 `/export`）；
   - **Zed 风格历史会话导入**：ACP 原生 `session/list` + `session/resume` / `session/load` 优先，本机 Claude / Codex / AGY（含真实 `USER_INPUT` / `PLANNER_RESPONSE` / `GENERIC` 结构解码）扫描兜底。
2. **外部 Agent 轨道（Herdr 零写入 + 单模去重 + 原生管理）**：
   - 严格 **单模视口去重（M7）**：存在强身份绑定的结构化会话默认进入 DSH 原生居中「对话」视图（含单底部输入框、可折叠思考链与工具分组、零终端框）；切换到「终端」或未绑定窗格时彻底隐藏底部输入框，仅展示 `visible` 终端画面 + IME 安全的键盘接管（保留 `Esc` 给 TUI，显式 `Ctrl+Shift+Esc`/按钮释放）+ 一键 `Herdr 聚焦` / `复制 attach`；按需加载 `Diff`；
   - 强身份 transcript 绑定（`realpathSync` 限定 `~/.claude|~/.codex|~/.gemini|~/.pi`，绝不按 `cwd+mtime` 猜测）；
   - 原生管理能力：按「状态 / 工作区」分组展示 Workspace & Git Worktree、行内悬停改名/对比/二次确认关闭、`+ 新建` Agent / Worktree 弹窗、主交互 + 右侧只读双视口对比、以及「设置」抽屉内的 `Herdr 对话流集成自检` 与一键安装；
   - **严格零写入不变量**：Herdr 永不向 DSH 会话库/工作区自动写入任何会话（仅在用户主动点击「导入 DSH」确认后显式导入）。

## 2. 不可逾越的工程底线

| 指标 | 硬上限 | 当前实测（v0.3.1） |
|---|---|---|
| `client.js` 打包体积 | **≤ 250 KB**（256,000 B） | **117,741 B**（46.0%） |
| 全部 CSS 体积 | **≤ 18 KB**（18,432 B） | **18,432 B**（100.0%） |
| 外部 UI 重依赖 | **0**（零 `echarts` / `@xterm/xterm`） | **0** |
| 视觉卫生 | 零 `backdrop-filter`、零原生 `<select>`、零 UI emoji | **单测守卫 100% 通过** |
| V4 序列化契约 | 真 DSH `Session` + `DeepSeekAdapter` + `AssistantStreamAccumulator` | **`test/v4-contract.test.mjs` 实测通过** |
| 安全底线 | 子进程 `shell: false`；`DSH_HOME` 隔离；UI 零裸 `fetch` | **单测守卫 100% 通过** |
| 生产隔离 | 实机验证仅在 `3082`（`~/.dsh-test`），绝不触碰 `3081` | **已验证** |

## 3. 目录结构

```text
index.js            DSH Host 入口（转发至 server/index.js）
client.js           构建产物（唯一经典脚本工厂，exports: { inject, apply }）
scripts/build.mjs   确定性 Bun 打包器 + 体积/seed-word/JSX 守卫
server/
  index.js          宿主 HTTP/SSE/命令路由
  acp/              ACP 客户端、AGY 双层模型、transcript 解码、便携交接、LlmAdapter 原地热切
  herdr/            本机 Unix Socket + SSH 远程、强身份 transcript 解析、视口租约与原生管理
  store/            原子落盘 config / bindings
client/             前端插件（sdk/、ui/、acp/、herdr/、styles.css、main.js）
shared/             前后端共享纯逻辑（attention 汇总、选项解析、类型常量）
test/               Node 原生单测与真实 DSH 宿主契约门禁（26 项全绿）
```

## 4. 里程碑

- **M0**：极简骨架 + 构建守卫 + `3082` 零报错实机热加载。
- **M1**：原生 ACP 轨道（发现、协议连接、`session/load` 回放去重、历史导入选择器、`ModelSelect`/`PermissionSelect`/`/` 集成）。
- **M2**：Herdr 零写入外部 Agent 双栏工作台（本机 socket + SSH 远程、Markdown 对话流、纯 ANSI 终端画面、Git Diff、审批/回复/中断、轻量设置抽屉）。
- **M3**：DSH 右侧栏轻伴随（单视口 + 收件箱 + 健康态 0 DOM 头部提示 + 无冲突快捷键）+ 明暗双主题打磨。
- **M4**：修复 v0.2 V4 tool-call 配对、流式单调 revision、真实 AGY transcript 解码缺陷；接入一等公民 `agy-acp`（双层模型与 `thought_level`）+ 真实宿主序列化契约单测门禁。
- **M5**：显式带上下文分叉、便携 JSON/Markdown 导入导出、Delta `unknown` 纠偏状态机、官方 `agy acp` 交接通道与无冲突 `/fleet-*` 斜杠命令。
- **M6**：基于官方 `ctx.llm.registerAdapter` 的单会话全双向原地热切（`DSH ↔ AGY ↔ Codex ↔ Claude ↔ OpenCode`），保留原生回合语义与全局默认隔离。
- **M7**：Herdr 单模视口去重（居中对话流 vs 无冗余输入框受控终端）、强身份 transcript 绑定、工作区/Worktree 分组管理、双视口只读对比与集成自检。
