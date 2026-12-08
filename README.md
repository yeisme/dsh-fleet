# dsh-fleet

在 DeepSeek Shell Host (DSH) 的同一段对话里切换原生模型、Antigravity、Claude Code、Codex 或 OpenCode。在外部 Agent 工作台把任务拆到 **1–6 个 Git worktree**，从一个看板查看谁在运行、谁在等审批，再打开对应泳道的 diff，提交改动或创建 PR。

**v0.6.0** 的发行合约加入 CLI 安装、八项本地诊断、离线商业授权和独立展示站。Community 可使用本地对话、并行编排和 Git 工作流。Pro/Team 增加组织标识、席位信息和优先支持标识。发行验收进度见 [路线图](docs/ROADMAP.md)。

## 在测试 profile 开始

以下命令适用于**已获取的 v0.6.0 包**。在包的持久安装目录运行，使用已初始化的 DSH Web 测试 profile，先核对 dry-run 给出的路径。生产 3081 与测试 3082 各用独立的 DSH home。

```sh
export DSH_HOME="$HOME/.dsh-test"
npx dsh-fleet --version
npx dsh-fleet install --dry-run --profile web
npx dsh-fleet install --profile web
npx dsh-fleet doctor
npx dsh-fleet license status
```

按 Web profile 的方式解析新依赖并在 3082 重新加载。登录后读取 `/plugin/fleet/health`，确认版本为 `0.6.0` 且 `dataDir` 位于测试 home。商业用户可通过 `npx dsh-fleet license activate "$fleet_license_key"` 激活已签发的 token。包获取、密钥输入、SSH 及回滚的完整命令见 [部署手册](docs/DEPLOYMENT.md)。

## 三个常用入口

| 想完成的工作 | 在 DSH 里的操作 |
| --- | --- |
| 在原对话继续工作 | 打开模型菜单或顶栏引擎徽标，选择已安装的 ACP 引擎。在支持的 AGY 模型下可以单独调节推理强度。旧版只读会话可通过 Handoff 分叉。 |
| 多路并行开发 | 命令面板 → 新建 → 多路并行编排。指定仓库和每路任务，在「编排」中查看运行、离线和待审批状态。广播会发给在线目标，包括 shell 窗格。 |
| 审阅与交付 | 打开泳道的 Diff 查看逐文件增删和补丁。提交会暂存该 worktree 的全部变更。Push、创建 PR 和文件还原需要显式确认。 |

## 基准与边界

| 项目 | 实测或实现依据 |
| --- | --- |
| 乐观引擎切换 | DSH ↔ AGY **4.9 ms**，记录于 `a4e08be`。该值衡量选择切换；模型首个回复另外计时。 |
| 100 条 AGY 历史 | **冷查 3.79 ms，热查 1.51 ms**，同一历史基准。 |
| 客户端 | v0.6.0 实测 `client.js` **125,872 B**、CSS **17,714 B**；核心源码 **6,964 行**（含 CLI、体检与离线授权）。 |
| 实时更新 | 每个标签页一条复用 SSE。观察窗格共享 watcher，最后一个观察者退出即释放。 |

Herdr 窗格操作不写 DSH 会话或工作区数据库。宿主鉴权保护全部 Fleet HTTP 路由。Git/SSH/ACP 子进程用独立参数启动；外部 pane 输入按 UID 限流，过期 revision 返回 409。查看本次发行的预算、已知边界和验收条件，可参阅 [技术规格](docs/SPEC.md)。

## 快捷键与斜杠命令

| 入口 | 用途 |
| --- | --- |
| `⌘K` / `Ctrl+K` | 打开命令面板。Web 宿主注册的备用组合键依冲突检测选择 Primary+Shift+K/J/E。 |
| `↑` / `↓`，`Enter` | 浏览 Inbox 或 Jump 列表；Enter 执行选项。在输入框中 Enter 发送，Shift+Enter 换行。 |
| `Esc` / `Ctrl+Shift+Esc` | 关闭浮层或取消改名；后一个组合键释放终端键盘捕获。 |
| `/fleet-import [关键词]` | 查找历史，预览或导入 JSON、JSONL、Markdown 和文本，上传上限 2 MiB。 |
| `/fleet-handoff` | 导出便携 JSON/Markdown、生成 12 KiB 交接摘要、分叉或派发给本机 AGY。 |
| `/fleet-engine <agy\|claude\|codex\|opencode\|dsh>` | 切换当前对话引擎或从旧会话分叉。 |

## 文档与展示站

| 文档 | 适合何时查阅 |
| --- | --- |
| [技术规格](docs/SPEC.md) | 接入 REST/SSE、实现 CLI 或核对授权及安全边界 |
| [架构](docs/ARCHITECTURE.md) | 了解宿主、ACP 进程、Herdr 事件和数据的所有者 |
| [部署与回滚](docs/DEPLOYMENT.md) | 安装、doctor、远程 Herdr、GitHub CLI 或故障排查 |
| [路线图](docs/ROADMAP.md) | 查验版本里程碑和 v1.0 GA 准备情况 |
| [变更日志](CHANGELOG.md) | 按版本追溯功能和修复的提交 |

独立展示站使用真实的 3082 工作台截图，已部署至 [dsh-fleet 在线展示站](https://yeisme.github.io/dsh-fleet/)。如需本地预览，从仓库根目录启动静态服务并打开 [site/ 本地展示站](http://127.0.0.1:4173/)。

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

插件代码采用 MIT 许可。授权文件描述商业支持权益。
