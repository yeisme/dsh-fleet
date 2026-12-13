# dsh-fleet

[English](README.md) | 简体中文

面向 **DeepSeek Shell Host (DSH)** 的旗舰插件：在同一段对话内实现 **4.9 ms 原地 ACP 引擎热切**（DSH 原生模型、Antigravity、Claude Code、Codex、OpenCode），并在外部 Agent 工作台提供 **1–6 路零冲突 Git Worktree 隔离编排**——涵盖 Best-of-N 同题竞速 Arena、只读跨模型 Judge 审查、语法高亮 Split Diff 与行内批注、每轮零污染 Git Checkpoint 一键 Rewind、内置 EN/ZH 双语界面与严格脱敏的可分享 Run 战报卡片。

**30 秒免安装在线体验：** [dsh-fleet 交互演练沙盒](https://yeisme.github.io/dsh-fleet/) —— 无需安装 DSH，直接在浏览器体验 4.9 ms 原地切引擎、文件租约碰撞雷达、Best-of-N 竞速裁判采纳胜者、Diff 行内批注回传修复与 Checkpoint 回溯。

## 快速开始

前置环境：**Node.js 22+**、已初始化的 **DSH** Web profile，以及至少一个 ACP 引擎适配器（使用多路 Worktree 编排时需 **Herdr v22**）。测试环境（`~/.dsh-test`、`3082`）与生产环境（`~/.dsh`、`3081`）保持严格隔离。

```sh
# 一行命令：向测试 DSH web profile 注册 dsh-fleet 并运行 8 项只读诊断
DSH_HOME="$HOME/.dsh-test" npx dsh-fleet install --profile web && DSH_HOME="$HOME/.dsh-test" npx dsh-fleet doctor
```

或按步骤先做 dry-run 预览、安装依赖并核对授权状态：

```sh
export DSH_HOME="$HOME/.dsh-test"
npx dsh-fleet --version
npx dsh-fleet install --dry-run --profile web
npx dsh-fleet install --profile web
pnpm --dir "$DSH_HOME/profiles/web" install
npx dsh-fleet doctor
npx dsh-fleet license status
```

在 `127.0.0.1:3082` 重新加载 DSH 并登录后，核对 `/plugin/fleet/health` 返回 `"version": "0.7.1"` 且 `dataDir` 位于 `$DSH_HOME/fleet-v2`。Tarball 离线安装、`.worktreeinclude` 隔离、`.dsh-fleet.json` SHA-256 信任钩子、SSH ControlMaster 与回滚步骤见 [部署与回滚手册](docs/DEPLOYMENT.md)。

## v0.7 核心能力

| 能力模块 | 工程实现 |
| --- | --- |
| **4.9 ms 原地 ACP 切换** | 在同一段对话内随时切换原生模型、Antigravity（双层基础模型 + 推理强度）、Claude Code、Codex 或 OpenCode，不修改用户全局默认模型。底层复用热进程池与模型目录缓存，支持便携 JSON/Markdown 导出、Delta 交接核对与显式分叉。 |
| **1–6 路零冲突 Worktree 隔离** | 每路独立 linked Git worktree，支持 `.worktreeinclude` 安全同步（`realpathSync` 防目录/符号链接逃逸，上限 64 文件 / 10 MiB / 32 MiB）、确定性端口与 Compose 前缀隔离（写入 `0600` `.dsh-fleet.lane.env` 并自动加入 Git `info/exclude`）、macOS APFS Copy-on-Write 瞬间复用依赖（`@cow:`，基于 `cp -cR` 且 `shell: false`）、SHA-256 信任确认的 `.dsh-fleet.json` 钩子，以及复用单条 SSE 的 15 秒 **文件租约碰撞雷达**。 |
| **Best-of-N Arena 与只读跨模型 Judge** | 2–6 个引擎同题竞速（`mode: "arena"`），经二次确认后并发执行统一 argv 验证命令（`POST /herdr/runs/:id/verify`，并发度 3，`shell: false`）；支持在隔离只读 ACP 进程池（`::ro::`，禁用 `writeTextFile`、无条件拒绝所有权限请求）中调用不同模型家族执行 **跨模型 Judge 审查**（`POST /herdr/judge`），输出结构化问题清单、一键发回泳道修复，并通过二次确认 `adopt-winner` 保留胜者并安全清理落选工作树。 |
| **语法高亮 / Split / 行内批注 Diff 与每轮 Rewind** | 零依赖纯 React 词法高亮器（零 `dangerouslySetInnerHTML`）、`Unified \| Split` 双视图、点击行号暂存多条行内批注并一键回传泳道修复、一键 Commit / Push / PR、白名单 **打开本地 IDE**（`cursor`、`code`、`zed`，服务端按 `uid` 解析路径，不信任客户端 raw `cwd`），以及零污染 **Git Checkpoints**（临时 `GIT_INDEX_FILE` + `git write-tree`，不碰 `git log`/`stash`，内置 5 秒 / 500 文件 / 50 MiB 熔断与回溯前强制 `pre-rewind` 安全备份）。 |
| **EN/ZH 双语界面与脱敏战报卡片** | `⌘K → 设置` 一键热切中文/英文（自动跟随宿主/浏览器语言，零刷新），并在编排板一键导出 `840×440` Obsidian Dark 风格 SVG/PNG **Run 战报卡片**（仅展示泳道数、引擎组合、耗时、Diff 增删、验证通过率与 0 碰撞徽标，严格脱敏，绝不含本机路径、仓库地址、密钥、Prompt 或代码正文）。 |

## 实测基准与工程预算

基于已合流的 v0.7.0 `main`（`7e49249`）实测，并由 `bun run check`、`bun run test` 与 `bun run release:check` 持续门禁校验：

| 指标 | 实测基线 | v0.7 预算与硬红线 |
| --- | --- | --- |
| 乐观引擎切换（DSH ↔ AGY） | **4.9 ms**（选择切换，记录于 `a4e08be`） | 衡量切换路径本身；模型首字响应独立计时 |
| 100 条 AGY 历史查询 | **冷查 3.79 ms / 热查 1.51 ms**（`a4e08be`） | mtime 索引查询；实时 ACP 列举按需开启（`live=1`） |
| 客户端产物（`client.js`） | **192,000 B**（当前 ACP 会话同步构建） | 软预算 **≤ 192,000 B**（构建硬上限 `256,000 B`） |
| 样式表（`client/styles.css`） | **24,542 B**（当前构建，`7e49249` 为 `22,552 B`） | **≤ 24,576 B**，零 `backdrop-filter`、零原生 `<select>`、零 UI emoji |
| 核心源码（`bin + server + client + shared`） | **9,102 行**（当前工作树，`bin` 130、`server` 5,852、`client` 2,733、`shared` 387） | **≤ 9,800 行** |
| 自动化测试 | 当前 release check **118/118 项全部通过** | 覆盖 ACP、Herdr、隔离/审查/回溯、CLI/授权与静态卫生门禁 |
| 实时传输与隔离边界 | 每页 **1** 条 SSE · Herdr 对 DSH 库 **0** 写入 | `server/herdr/*` 对 `server/acp/*` 严格 **0** 导入（共享 `shared/transcript-decoder.js`），全链路 `shell: false` |

全部 `/plugin/fleet/*` 路由受 DSH `connection.requestRejection`（未鉴权返回 403）与 64 KiB JSON 请求体上限保护。所有 Git、`gh`、SSH、IDE、`cp -cR`、Hook 与验证命令均以显式 argv 数组和 `shell: false` 执行。

## 快捷键与斜杠命令

| 入口 | 用途 |
| --- | --- |
| `⌘K` / `Ctrl+K` | 打开命令面板（跳转、待办收件箱、新建并行/Arena 编排、导入、交接、设置与 EN/ZH 语言切换）。 |
| `↑` / `↓`，`Enter` | 浏览 Inbox 或 Jump 列表；`Enter` 执行。输入框中 `Enter` 发送，`Shift+Enter` 换行。 |
| `Esc` / `Ctrl+Shift+Esc` | 关闭浮层或取消重命名；`Ctrl+Shift+Esc` 释放终端键盘捕获。 |
| `/fleet-import [关键词]` | 查找外部历史或导入便携 JSON、JSONL、Markdown、纯文本（上传上限 2 MiB）。 |
| `/fleet-handoff` | 导出便携 JSON/Markdown、生成 12 KiB 交接摘要、分叉或派发给本机 AGY。 |
| `/fleet-engine <agy\|claude\|codex\|opencode\|dsh>` | 原地切换当前对话引擎，或从旧版只读会话分叉。 |

## 文档导航

| 文档 | 查阅场景 |
| --- | --- |
| [技术规格（SPEC）](docs/SPEC.md) | 接入 REST/SSE 协议（含全部 7 个 v0.7 端点）、核对 Arena/隔离/Judge/Checkpoint 语义、安全边界与门禁矩阵 |
| [系统架构](docs/ARCHITECTURE.md) | 了解进程拓扑、严格 0 导入模块边界、状态所有者与体积基线 |
| [部署与回滚](docs/DEPLOYMENT.md) | 测试环境安装、`.worktreeinclude`、SHA-256 信任 `.dsh-fleet.json` 钩子、SSH ControlMaster、v0.7 验收清单与回滚 |
| [路线图](docs/ROADMAP.md) | 查看已交付里程碑（`v0.2`–`v0.7.1`）与后续规划（`v0.8.0` ACP v2、`v0.9.0` 移动 PWA/IM、`v1.0.0 GA`） |
| [变更日志](CHANGELOG.md) | 按版本追溯功能交付、问题修复与对应提交 |

如需在源码目录本地预览交互展示站：

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

## 开源许可

插件代码采用 **MIT License** 开源发布。所有核心 ACP 切换、多路 Worktree 隔离编排、Arena 竞速、跨模型 Judge 审查、Diff/Rewind 与双语能力完全开放无付费墙。内置的 Ed25519 离线授权层（`DSHF1`）用于需要组织标识、席位元数据与优先支持的商业团队。
