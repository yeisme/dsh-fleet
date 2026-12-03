# DSH Fleet V26 施工任务与验收清单（Tasks & Verification）

> **规格**：[V26-UX-SPEC.md](./V26-UX-SPEC.md) · **分支**：`v26/command-desk` · **执行**：Claude 分期实现，每期门禁全绿后本地提交 `feat(v26): …`

## 0. 全局铁律

1. **热点文件单负责人**：`src/main.js`、`src/app/fleet-view-impl.jsx`、`src/fleet/pane-view.jsx`、`src/sdk/adapters/http.js`、
   `src/bridge/fleet-bridge-store.js`、`lib/app/compose.js` 每期只允许一个负责人修改。并行 lane 只改租约内文件，不手改 `client.js`（仅 `bun run build:client` 重建）。
2. **每期合流前必过**：`bun run build:client && bun run check && bun run test`；13 个 CSS 文件、`--dsw-*` 仅在 `00-tokens.css`、零 `backdrop-filter` / 原生 `<select>` / UI emoji / `state-done-*`；
   `src/features/*` 互不 import；UI 层零裸 `fetch` / `EventSource` / `/plugin/fleet/` 字面量；子进程 `shell: false`。
3. **改文案或选择器前**先 `grep -rnF` `test/`，源码与测试同一提交；存量被测试钉住的文案冻结到 Phase 4 统一修改。
4. **实机只在 3082**：`node scripts/release-verify.mjs --live-port=3082 --protect-port=3081`、`node scripts/taste-gate.mjs --port=3082 --protect-port=3081`。

## Phase 0：设计文档 + 地基

| Lane | 内容 | 租约 |
|---|---|---|
| 0.1 | 本文件与 V26-UX-SPEC.md | `docs/design/V26-*.md` |
| 0.2 | 视口管线：compose 按构造器真实参数接线、`executeAction` 显式 501、关闭改 `dispose()`；多路复用视口流；`HttpAdapter` 视口方法；domain 只留规范方法名；`/act` 文字类动作限速 + 审计 | `lib/app/compose.js`、`lib/api/routes/viewports.js`、`lib/fleet/viewports.js`、`lib/fleet/actions.js`、`src/sdk/adapters/http.js`、`src/sdk/domains/viewports.js` |
| 0.3 | `summarizeAttention`、单一 seen map 与迁移、审批选项解析器、`respondApproval` | `shared/fleet/attention.js`、`lib/fleet/attention.js`、`src/fleet/store-client.js`、`src/state/selectors.js`、`src/fleet/nav-icon.jsx`、`shared/fleet/approval-options.js`、`src/ui/approval/respond-approval.js` |
| 0.4 | 死 CSS 清理、token 修复、孤儿模块 | `src/ui/styles/*`、`unified-inbox-drawer.jsx`（token 名）、`xterm-terminal.jsx`（一处颜色） |
| 0.5 | jumpSignal 只消费一次且只选中；IME 守卫；`machines` 字段；Teams/Bots 不受 herdr 门控；热点文件死代码 | `src/app/fleet-view-impl.jsx`、`src/ui/im/im-mention-composer.jsx`、`src/features/connections/connections-view.jsx`、`src/fleet/pane-view.jsx`、`src/bridge/fleet-bridge-store.js` |

**机器断言**
1. `createViewportsDomain(adapter).close('vp-1')` 不会调用 `adapter.close`（共享 SSE 不被拆）。
2. compose 传给 `createViewportManager` 的参数名与构造器一致；`dispose()` 在插件卸载时被调用。
3. 多路复用流 `GET /plugin/fleet/viewports/stream?ids=a,b` 的每个事件携带 `leaseId`；任一 lease 不存在时其余照常。
4. 同一 pane 的 `/act` 文字类请求超过 2 次/秒返回 429 `rate-limited`；每次写入记录审计。
5. `summarizeAttention` 为导航角标、顶栏、跳转、收件箱的唯一来源；旧 seen key 迁移后被删除。
6. 同一 jumpSignal 序号只处理一次；IME 组合中按回车不发送；herdr 断开时团队协作可渲染；Nodes 读取 `machines`。
7. CSS 释放 ≥25 KB，总量上限下调并为 V26 新样式预留余量。

## Phase 1：共享视口 + ACP 轨 + Nodes

| Lane | 内容 |
|---|---|
| 1A | `src/ui/viewport/{agent-viewport.jsx, use-viewport-lease.js, lease-registry.js, takeover-composer.jsx}`、`src/ui/approval/approval-card.jsx`；从 `pane-view.jsx` 抽离；右栏获得输入框；切换器只切标签 |
| 1B | ACP：异步导入（可选参数）+ 进度、只读升级续聊、选择器打磨、安静空闲态、引擎菜单三分组、会话标题 |
| 1C | Nodes：真实 SSH 主机与诊断、ACP 能力探针、历史对话内嵌选择器、工作区管理清理与确认、蓝图死胡同 |

**机器断言**：租约每个 pane 只 open 一次（revision 变化不重开）；`transcript.reset` 替换帧、重连不重复；卸载 / `pagehide` 关闭租约；
输入框 IME 安全、超长拒绝；只读副本「续聊」后 binding 变为可续聊；异步导入返回 202 并可查询进度。

## Phase 2：指挥台 + 可视化 + 团队协作

| Lane | 内容 |
|---|---|
| 2A | `src/features/live/*`：名册、舰队脉搏、状态泳道、监看墙、拓扑抽屉；实时运行默认挂指挥台；监控大盘迁入「诊断与用量」；5 个审批入口统一 `respondApproval` |
| 2B | 团队协作：IME、Bots 模式按钮、草稿分离、中断确认、成员「查看」打开视口抽屉、文案统一 |

**机器断言**：全程不离开舰队页即可 批准 / 回复 / 中断；监看墙 4 格只有 1 条视口事件流；关闭后诊断计数 2 s 内归零；泳道段与遥测一致。

## Phase 3：DSH 原生伴随

右栏「Agent 收件箱」（guide + keepMounted，失败降级）；`fleet-pane` 地址带标签；对话头部胶囊（健康态 0 DOM）；宿主快捷键候选和弦；
终端按钮打开 Agent 自己的画面；只读副本 `conversation.blocks`；交接 / Fork 走 `startSession({ prompt })`；会话菜单去重与 `contextMenus.notify`。

**机器断言**：快捷键不与宿主「归档会话」冲突；只读会话输入框被锁；收件箱可在任意对话中审批；所有宿主新能力缺失时插件仍正常加载。

## Phase 4：视觉统一 + 文案 + 门禁

按钮 / 胶囊 / 空态统一；词汇表与时长格式落地；暗色走查；`taste-gate` 覆盖新视图（含监看墙）；CSS 每文件额度重分配；bundle 预算收紧。

**机器断言**：taste-gate（视图 × 1280/1440 × 明暗）全绿；无未定义 CSS 变量；词汇表禁用词零命中。
