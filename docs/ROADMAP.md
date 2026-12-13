# dsh-fleet 路线图

## 已交付里程碑（v0.2 – v0.7.1）

| 版本 | 状态 | 交付能力 | 代码依据与实测门禁 |
| --- | --- | --- | --- |
| v0.2.0 · M0–M3 | 已交付 | 从零建立 DSH 插件。原生 ACP 对话支持逐会话选模型与历史导入；Herdr 本地/SSH 工作台提供外部窗格与 Diff；建立体积与 Herdr 零写入红线。 | `3d6f7ca` → `20bcb77`。 |
| v0.3.x · M4–M7 | 已交付 | AGY 双层模型与推理强度选择、便携导入导出与 Delta 核对、官方 adapter 原地切换、受控终端、强身份 transcript 绑定与 Worktree 管理。 | `2c3256a`、`ec44902`、`004ec1d`、`0e18387`、`4750536`。 |
| v0.4.0 – v0.4.1 | 已交付 | 统一 ACP 运行时、热进程池与 mtime 历史索引（11,984 → 4,906 行，乐观切换 4.9 ms）；Herdr v22 事件推送与单 SSE 复用；交互式 Diff 提交/还原与暗色主题打磨。 | `a4e08be`、`677bc94`、`1b62cb5`、`287eade`、`46d4d95`。 |
| v0.5.0 · 并行交付 | 已交付 | 1–6 路 Fleet Run、独立 linked Git worktree、广播与集中审批；Diff 抽屉一键提交、推送与创建/复用 PR；Worktree 优先安全清理。 | `ca66315`、`52f234f`、`d89b171`、`5e61ddd`。 |
| v0.6.0 · 发行合约 | 已交付 | `dsh-fleet` CLI 安装/卸载与 `.bak-*` 备份、8 项只读 `doctor`、离线 Ed25519 授权层、`site/` 静态展示站与 GitHub Pages 自动部署。 | `5fcd4f1`、`d0711c7`、`96ab976`、`df0ff54`、`6cd0960`。 |
| v0.7.0 · 零冲突闭环与裁判 | 已交付 | Worktree 隔离（`.worktreeinclude`、确定性端口、APFS `@cow:`、SHA-256 信任钩子）、15 s 文件碰撞雷达、Best-of-N Arena + 批量验证 + `adopt-winner`、只读跨模型 Judge（`::ro::` 池）、零污染每轮 Git Checkpoints & Rewind、语法高亮 Split Diff 与行内批注、`Open in IDE`、`shared/transcript-decoder.js` 严格 0-ACP 导入边界、官网 30 秒交互演练沙盒。 | `10c1a34`、`79aeffe`、`564b52a`、`cb56be2`、`cf1f511`，合流于 `7e49249`：`client.js` 165,409 B、CSS 22,552 B、核心 8,562 LOC、38/38 单测 PASS、3082 真机与双端视觉 QA 全部通过。 |
| v0.7.1 · 全球开源首发包 | 已交付 | 英文主 `README.md` + 完整中文 `README.zh-CN.md`、内置 EN/ZH 即时双语切换（`client/i18n.js`）、严格脱敏的 Obsidian Dark SVG/PNG Run 战报卡片（`client/receipt-card.jsx`）、升级版 v0.7.1 权威文档与 Tag 驱动 GitHub Release / SHA256 自动化发布流水线（`.github/workflows/release.yml`）。 | 沿用当前门禁（`client.js <= 192,000 B`，当前构建 `192,000 B`、`styles.css` 当前 `24,542 B`、核心当前 `9,102 LOC`、`release:check` 5/5 PASS、0 路径/密钥泄露）。 |

版本历史与提交清单见 [变更日志](../CHANGELOG.md)。

## v0.7.x 工程门槛复核（已完成）

- [x] **Herdr 对 ACP 严格 0 导入边界闭合**：纯解码器迁至 `shared/transcript-decoder.js`，删除 `server/acp/transcript-decoder.js`，`test/server-hygiene.test.mjs` 对全部 `server/herdr/*.js` 强制 0 导入与 0 DSH 写入门禁。
- [x] **全量体积与卫生门禁**：`bun run build:client`、`bun run check`、`bun run test`、`bun run release:check` 均纳入自动化验证，并在 `.github/workflows/release.yml` 上于 Tag 发布时强制执行。
- [x] **3082 实机与双端视觉验证**：验证单 SSE 重连、租约归零、Arena + 碰撞雷达 + 批量验证 + 只读 Judge + Split Diff 行内批注 + Checkpoint Rewind + `adopt-winner` + 清理，且生产 `3081` 零触碰。

---

## Post-v0.7 路线图（v0.8.0 – v1.0.0 GA）

以下版本规划源自产品战略对齐与 120 项机会矩阵，继续坚持 **MIT 开源核心 + DSH 纯插件基因 + 严格安全与体积红线**：

### v0.8.0 · ACP v2.0 全球标准旗舰 + 配额与权限规则

聚焦协议标准领先与多引擎治理（详见 [生态方案合集](ECOSYSTEM-PLAYBOOK.md)）：
- **ACP Registry 一键商店与 Pi 一等接入（`D025`）**：发现、校验并一键配置社区与官方 ACP 适配器，内置 `pi-acp`（`fleet-acp:pi-acp`，驱动 `pi --mode rpc --model pi/auto`）发现与能力矩阵展示。
- **ACP Schema v2、原生 `session/fork` 与结构化 Handoff 锚点（`D026` / `D027`）**：优先使用原生协议分叉与结构化能力协商，保留旧版兼容降级路径；在 ≤12 KiB 交接摘要中引入改动文件/决策/验证命令锚点，并与跨工具 `project-memory` 联动以缓解有损交接。
- **MCP-over-ACP 桥接（`D028`）**：对接 DSH 官方 `dsh-mcp-manager` 与 `${credential:REF}` 零明文凭据体系，在切换引擎或派发子会话时安全透传白名单 MCP Server 配置。
- **交互式 Plan 视图（`D030`）**：在工作台直接展示并逐项确认/驳回 Agent 产出的多步骤执行计划。
- **多引擎配额雷达（`D061`）**：汇总各 ACP 引擎的会话速率、错误/限流信号、主/辅（`purpose`）路由占比与健康度，辅助 Arena 与切换决策。
- **声明式权限白名单（`D073`）**：按仓库/命令/路径模式声明细粒度自动放行或拦截策略，减少高频审批疲劳同时保持 fail-closed。

### v0.9.0 · 离座自由：免费移动 PWA + 飞书 / IM 远程审批

聚焦移动端与异步协作闭环：
- **手机 PWA 指挥舱（`D049`）**：轻量响应式移动端视图，随时查看 1–6 路编排进度、Diff 摘要与碰撞预警。
- **飞书 / Slack / Telegram 交互卡片审批（`D050` / `D051`）**：将外部 Agent 的高风险操作与审批选项安全推送至 IM 卡片，点击后回写受控确认决策。
- **Tailscale 扫码配对（`D052`）**：零公网暴露的私网安全接入与短期设备配对流程。
- **风险评级统一审批收件箱（`D055`）**：按文件/命令敏感度对跨泳道待审批项分级排队，支持批量查看上下文。
- **毫秒级原生通知（`D053`）**：针对审批阻塞、碰撞升级、验证失败与 Arena 完成触发桌面与移动即时提醒。

### v1.0.0 GA · 多阶段 DAG 自治 + 商业可持续底座

聚焦规模化研发流水线与企业级交付就绪：
- **三层链 DAG 流水线（`D037` / `D038`）**：支持「规划 → 多路并行实现 → 跨模型审查/验证 → 采纳合流」的可复用多阶段编排图。
- **夜间定时 Automations（`D042`）**：在隔离 Worktree 中按计划执行巡检、回归修复与只读审查，次日产出可核对 PR 与战报。
- **FinOps 成本账本与熔断（`D062` / `D064`）**：按 Run/泳道/引擎统计 Token 与时长预算，触发阈值自动暂停防失控。
- **团队策略、脱敏审计与企业离线支持包（`D074`–`D079`）**：组织级策略下发、结构化脱敏操作审计日志，以及基于既有 `DSHF1` 离线授权的企业支持与 SLA 交付包。

### v1.0 GA 商业就绪清单

- [ ] **客户可安装与可回滚**：在受支持的 DSH / Node 矩阵上，通过 GitHub Release 校验和制品完成干净安装、升级与回滚演练。
- [ ] **会话与长任务可恢复**：宿主重启与子进程异常退出后，活动绑定、旧会话只读迁移、未知 Handoff 核对与 Run 状态 100% 可恢复。
- [ ] **外部与远程操作可核对**：在专用测试仓与远端 Herdr 主机实测 SSH、策略拦截、部分失败恢复、主仓保护与零泄漏清理。
- [ ] **授权与审计可运营**：演练离线签发、到期边界、公钥轮换、过期优雅回退至 Community 与脱敏诊断导出。
- [ ] **性能与视觉持续回归**：每个候选版本均留存切换延迟、冷热历史查询、长时间 SSE 内存/租约回归及 Light/Dark 多断点真机视觉记录。

各项协议约束、数值预算与验收命令见 [技术规格](SPEC.md) 与 [部署手册](DEPLOYMENT.md)。
