# dsh-fleet v0.2（全新极简重构）架构规范

## 1. 产品定位（只做两件事）

1. **原生 ACP 轨道（Zed 对齐）**：
   - 在 DSH 原生对话内直接使用外部 ACP Agent：**Claude Code ACP**、**Codex ACP**、**OpenCode ACP** 及用户自定义 ACP 命令；
   - 像 Zed 一样支持 **新建对话** + **导入历史对话**（ACP 原生 `session/list` + `session/resume` / `session/load` 优先，本机 Claude/Codex/AGY transcript 扫描兜底，支持只读副本与 L3 摘要续聊）；
   - 100% 复用 DSH 官方对话流、工具调用、审批、`<DiffBlock>`、`ModelSelect`、`PermissionSelect` 与 `/` 补全；对话内零多余悬浮条（仅断连/认证/只读时显示单行内联条）。
2. **外部 Agent 轨道（Herdr 零写入）**：
   - 左侧导航一个极简「外部 Agent」双栏主屏：左名册（需要你 → 本机 → SSH 远程），右视口（对话流原生 Markdown / 轻量纯 ANSI 终端画面 / 按需 Git Diff + 底部回复/审批/中断）；
   - 右上角轻量「设置」抽屉管理 SSH 远程主机、写策略与自定义 ACP 命令；
   - DSH 右侧栏仅留 2 个轻伴随页面：单个外部 Agent 视口（`fleet-pane`）与「Agent 收件箱」（`fleet-inbox`）；
   - **严格零写入不变量**：Herdr 永不向 DSH 会话库/工作区写入任何会话。

## 2. 不可逾越的工程底线

| 指标 | 硬上限 |
|---|---|
| `client.js` 打包体积 | **≤ 250 KB**（raw） |
| 全部 CSS 体积 | **≤ 18 KB**（单文件 `client/styles.css`） |
| 外部 UI 重依赖 | **0**（不引入 `echarts` / `@xterm/xterm` / 历史 legacy 脚本） |
| 视觉卫生 | 零 `backdrop-filter`、零原生 `<select>`、零 UI emoji、100% 继承 DSH 宿主主题变量 |
| 安全底线 | 所有子进程 `shell: false`；`DSH_HOME` 严格隔离；UI 层零裸 `fetch`（统一经 `client/sdk/`） |
| 生产隔离 | 实机验证仅在 `3082`（`~/.dsh-test`），绝不触碰 `3081`（`~/.dsh`） |

## 3. 目录结构

```text
index.js            DSH Host 入口（转发至 server/index.js）
client.js           构建产物（唯一经典脚本工厂，exports: { inject, apply }）
scripts/build.mjs   确定性 Bun 打包器 + 体积/seed-word/JSX 守卫
server/             宿主后端（HTTP/SSE 路由、ACP 协议与历史导入、Herdr 本机/SSH 视口）
client/             前端插件（sdk/、ui/、acp/、herdr/、styles.css、main.js）
shared/             前后端共享纯逻辑（attention 汇总、选项解析、类型常量）
test/               Node 原生单测
```

## 4. 里程碑

- **M0**：极简骨架 + 构建守卫 + `3082` 零报错实机热加载。
- **M1**：原生 ACP 轨道（发现、协议连接、`session/load` 回放去重、历史导入选择器、`ModelSelect`/`PermissionSelect`/`/` 集成）。
- **M2**：Herdr 零写入外部 Agent 双栏工作台（本机 socket + SSH 远程、Markdown 对话流、纯 ANSI 终端画面与按键、Git Diff、审批/回复/中断、轻量设置抽屉）。
- **M3**：DSH 右侧栏轻伴随（单视口 + 收件箱 + 健康态 0 DOM 头部提示 + 无冲突快捷键）+ 明暗双主题打磨 + `3082` 全链路验收。
