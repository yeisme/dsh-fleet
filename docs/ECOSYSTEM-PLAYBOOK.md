# DSH 插件与 ACP 交互生态方案合集（Ecosystem Playbook）

> 本文档是 **DeepSeek Harness（DSH）× `dsh-fleet` × Pi 生态** 的统一架构说明与落地手册，聚焦 **“运行时字符串路由 + 双向 ACP 总线 + 零明文凭据 + 跨工具工程复用”** 四大核心原则。

---

## 一、第一性原理：为什么 DSH 能“随意切引擎”？

切换的不是“会话”，而是 **“下一次请求由哪个 `provider` 字符串路由处理”**。DSH 的 LLM 层是一张插件式路由表，`provider` 只是一个字符串标识，**谁能实现 `stream()` 谁就能当 provider**——原生 HTTP 适配器（如 `magpie`）与 stdio JSON-RPC 适配器（如 `fleet-acp:agy-acp`、`fleet-acp:pi-acp`）在宿主眼里完全同构。

### 三层切换机制

```mermaid
flowchart LR
    subgraph Host["1. DSH 宿主层 (dsh-llm + dsh-agent)"]
        REG["ctx.llm.registerAdapter(providers, adapter)<br/>支持 handle.replace() 原子替换路由"]
        SEL["agent.model.select()<br/>追加 model/selection 事件（不进模型历史）<br/>恢复优先级: recorded > lastUsed > AgentOptions"]
    end

    subgraph Bridge["2. 桥接层 (dsh-fleet)"]
        PROV["伪装为普通 provider: fleet-acp:<presetId><br/>实现 providerInfo / resolveModel / prepareCall / stream"]
        HO["三态 Handoff 状态机 (idle / unknown / confirmed)<br/>+ purpose 辅助调用强制回退原生模型"]
    end

    subgraph Proc["3. 引擎进程层 (pool.js + discovery.js)"]
        POOL["热进程池 key=preset::canonicalCwd<br/>最多 4 进程 / 10 分钟空闲 TTL / shell:false"]
        CAT["catalog-cache.json + 24h 能力探测缓存<br/>单进程多 acpSessionId 复用"]
    end

    REG <--> PROV
    SEL --> PROV
    PROV --> HO --> POOL
    POOL <--> CAT
```

1. **宿主层（DSH）**：
   - `ctx.llm.registerAdapter(providers, adapter)` 声明路由，重复注册原子失败，绝无半生效态。
   - `agent.model.select()` 是同步内存写 + 追加一条 `model/selection` 会话事件（不进入模型上下文历史，仅进 projection 与持久化日志），重启或重开面板后按 **`recorded > lastUsed > AgentOptions`** 恢复。
2. **桥接层（`dsh-fleet`）**：
   - 命名约定 `fleet-acp:<presetId>`（`agy-acp` / `claude-acp` / `codex-acp` / `opencode-acp` / `pi-acp`）。
   - `switchEngine()` 只做 5 件事：校验 `experimentalInPlaceSwitch !== false` → 校验 `agent.status === 'idle'` 且非 `subagent` 且 inbox 为空 → 构造 `nextSel` → 同步 `agent.model.select(nextSel)` → 落盘 binding。**切换路径不触发进程 spawn 与 JSON-RPC handshake**（推迟至下次请求的 `_streamAdapterCall()`），这是 4.9 ms 级乐观切换的机制根源。
3. **进程层（热池 + 目录缓存）**：
   - `pool.js` 按 `presetId::canonicalCwd` 维护最多 4 个热进程（LRU 淘汰 + 10 分钟空闲 TTL，`shell: false`，换行分隔 JSON-RPC 2.0 over stdio），单进程可复用多个 `acpSessionId`。
   - 只读裁判池隔离在 `presetId::ro::canonicalCwd`（`writeTextFile: false`，拒收一切权限请求）。

---

## 二、状态交接与三条切换路径

状态存在于外部引擎进程内，而 DSH 宿主只持有统一事件流，因此 `dsh-fleet` 在协议边界做了三件硬活：

1. **增量上下文交接（Delta Handoff）**：
   - `extractMessagesForDelta` 取出 `lastSyncedCount` 之后的增量轮次，经 `buildSummaryContext(..., { maxBytes: 12 * 1024 })` 压成 ≤12 KiB 交接摘要拼入 `promptBody` 前缀。
   - **三态状态机防重发**：
     - `idle`：新线程起手；
     - `unknown`：已发 delta 但成败未知 → 下次不重算全量，直接用 `pendingContext` 顶上；
     - `confirmed`：收到 `stopReason` 后清空 `pendingContext` 并推进 `lastSyncedCount`。
2. **线程续接（Thread Resume）**：
   - 每个引擎在 `engineThreads[presetId].acpSessionId` 记录远端会话 ID；切回原引擎时按能力探测缓存依次尝试 `session/resume` → `session/load` → `session/new`。
3. **辅助调用隔离（Purpose Bypass）**：
   - 凡带 `options.purpose` 的内部请求（会话标题生成、上下文压缩等），**永远回退到原生模型**，绝不进入 ACP 引擎会话历史。

### 三条切换路径决策表

| 操作 | 入口 | 作用域 | 适用场景与约束 |
| --- | --- | --- | --- |
| **原地热切** `switchEngine` | `/fleet-engine <preset>` 或引擎栏 | 同会话换 provider，历史不动 | 毫秒级；要求 `idle`、非 `subagent`、inbox 空；跨引擎伴随 ≤12 KiB 有损交接 |
| **交接分叉** `forkSessionToEngine` | 面板「交接分叉」 | 新建 DSH 原生会话，`buildSeedEvents` 迁移 turns | 秒级；源会话零污染、可随时回溯，适合跨引擎重任务交接 |
| **模型 / 推理强度切换** `setModel` | 模型下拉 | 同引擎内换 `modelId + effort`，下发 `session/set_config_option` | 零损、无需 handoff，优先用于同家族升降档 |

---

## 三、正视四大架构边界与工程对策

| 架构边界 | 风险表现 | 生态级工程对策 |
| --- | --- | --- |
| **1. 12 KiB 文本交接是有损的** | 跨引擎切换靠摘要“纸条”，工具调用中间态、已读文件细节与隐式意图会衰减 | **跨工具共享 `project-memory`**：`@local/dsh-engineering-kit` 与 Pi 双向读写 `~/.pi/agent/project-memory/*.md`，把仓库构建命令、架构约束与关键结论沉淀为结构化事实，切引擎后自动注入；并在 v0.8 Handoff 中演进为结构化交接锚点 |
| **2. 跨引擎 `replayState` 断裂** | DSH 仅在同 adapter 实例 + 同 provider 路由下传递 `replayState` | **分层切换策略**：同引擎升降档走 `setModel`（无损），跨引擎长任务走 `forkSessionToEngine` 或 Arena，短交互才走 `switchEngine` |
| **3. `experimentalInPlaceSwitch` 拒 busy / subagent** | 高并发时易撞 `409 (agent_busy / inbox_pending)`，子代理会话禁止原地切 | **并行隔离分流**：多路并行写与交叉审查走 `dsh-fleet` 1–6 lane Worktree + `::ro::` Judge 池，或 DSH 原生 `dsh-experimental-tool-worktree` |
| **4. `purpose` 辅助调用隐性混用 provider** | 主对话走 ACP 引擎，标题/压缩走原生 `magpie`，账单与日志口径易混淆 | **显式钉死原生辅助路由**：由 SSoT 同步脚本将四 profile 的 `agent-default-model` 与 `acp` 默认值统一钉死为 `magpie/group/daily`，让主/辅路由清晰可审计 |

---

## 四、Pi 生态 vs DSH 原生能力映射（不重造轮子）

以本机 `pi`（`1.9.0` + `~/workspace/pi-local-extensions`）为能力标杆，DSH 侧坚持 **“原生已有即复用、原生缺失才造插件”**：

| Pi 侧能力 | DSH 0.2.2-rc.5 原生包 | 本生态落点 |
| --- | --- | --- |
| `models.json` + `pi/auto` | `llm-pi-ai` + Magpie `group/daily\|coding\|strong` | `scripts/sync-dsh-ecosystem.mjs` 从 `~/.pi/agent/models.json` 单向同步四 profile |
| `mcp.json` + `codemode` | `@deepseek-ai/dsh-mcp-manager` + `dsh-tool-executor-ptc` | 5 个 HTTP MCP 全注册（凭据走 `${credential:REF}` 零明文），默认启 `yeisme-gateway` 与 `eikona`；PTC 提供 `~/.dsh/patches/ptc-on.yml` 按需叠加 |
| `worker-runtime.ts`（超时/后台/大结果裁剪） | `dsh-tool-jobs`、`dsh-tool-call-timeout-policy`、`dsh-compaction-tool-result-pruner` | 直接复用原生包，不重复开发 |
| `safety-guard.ts`（防死循环/敏感路径/高危命令） | `dsh-repeat-tool-reminder`、`dsh-sandbox-policy`、`dsh-fleet` Git Checkpoints | `@local/dsh-engineering-kit` 补齐 `danger-full-access` 下的敏感路径与高危 bash 二次护栏 |
| `code-intel.ts`（`code_outline` + 编辑后快速诊断） | 无内置等价物 | `@local/dsh-engineering-kit` 提供 `code_outline` 与零噪快速诊断 |
| `project-memory.ts`（`remember_project`） | 无跨仓自动记忆 | `@local/dsh-engineering-kit` 与 Pi 共用 `~/.pi/agent/project-memory/` |
| `subagent.ts` + `workflow.ts` | `dsh-plan-mode`、`dsh-goal`、`dsh-agent-team`、`dsh-experimental-tool-worktree`、`dsh-fleet` | 复用原生 + ACP profile 启用 `dsh-experimental-tool-worktree` + Web 接入 `dsh-fleet` |
| Pi 本体接入外部客户端 | 无原生 ACP | 新增零依赖 `pi-acp`（`pi --mode rpc` → ACP v1 stdio），同时接入 `dsh-fleet`（`fleet-acp:pi-acp`）与 Zed |

---

## 五、四 Profile 治理与双向 ACP 矩阵

### DSH 四 Profile 分层规范

| Profile | 定位 | 必装增强 | 协议铁律 |
| --- | --- | --- | --- |
| `web` | 人类交互主工作台（Staging `3082` → Prod `3081`） | `dsh-fleet` + `@local/dsh-engineering-kit` + `dsh-mcp-manager` + 业务插件 | 所有变更先在 `~/.dsh-test` 验收，`.bak-*` 备份后再切生产 |
| `acp` | 标准 ACP v1 自动化 stdio 服务器（供 Zed / 外部编排调用） | `@local/dsh-engineering-kit` + `dsh-experimental-tool-worktree` + `dsh-mcp-manager` | **严禁挂载任何 UI 插件；保持 `hmr.disabled: true`、`session-title-llm.disabled: true`；stdout 100% 仅输出 JSON-RPC 帧** |
| `console` / `headless` | 终端交互与单次脚本执行 | `@local/dsh-engineering-kit` + 统一 `llm-pi-ai` | 与 `web` / `acp` 共享同一份模型 SSoT 与项目记忆 |

### 统一 ACP 引擎矩阵（DSH Web `dsh-fleet` & Zed 共享）

- **DSH 自身**：`dsh --profile acp`（作为 Zed 等外部客户端的 ACP Server；`dsh-fleet` 刻意排除递归自调 `dsh acp`）
- **Antigravity**：`agy acp`（`fleet-acp:agy-acp`）
- **Claude Code**：`claude-agent-acp`（`fleet-acp:claude-acp`）
- **Codex**：`codex-acp`（`fleet-acp:codex-acp`）
- **OpenCode**：`opencode acp`（`fleet-acp:opencode-acp`）
- **Pi**：`pi-acp`（`fleet-acp:pi-acp`，底层 `pi --mode rpc --model pi/auto`）

---

## 六、演进衔接与验证红线

1. **凭据零明文**：任何 `cordis.patch.yml`、插件源码与文档均不得包含明文 Token，统一使用 `${credential:REF}` 引用 `.credentials.yaml`。
2. **体积与隔离门禁**：`dsh-fleet` 每次改动必须通过 `bun run check && bun run test && bun run release:check`，维持 `client.js <= 192,000 B`、`styles.css <= 24,576 B`、核心 `<= 9,800 LOC`、`server/herdr/*` 严格 0-ACP 导入。
3. **ACP 纯净性门禁**：`@local/dsh-engineering-kit` 与 `pi-acp` 禁止一切 `console.log` / `process.stdout.write` 非协议输出，由 `acp-smoke.mjs` 与 `pi-acp.test.mjs` 自动化断言。
