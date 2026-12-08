# dsh-fleet v0.7.1 部署与回滚

目标环境是一个已经初始化的 DSH Web profile。以下流程在 **`~/.dsh-test`、`127.0.0.1:3082`** 验证 `v0.7.1` 发行包。生产环境 **`~/.dsh`、`3081`** 及其运行进程保持完全隔离、零触碰。安装器负责 profile 注册；依赖解析、Worktree 隔离配置、宿主启动与端到端验收分别核对。

## 1. 选定包、profile 与运行账号

准备 DSH CLI、Node.js 22 或更新版本、npm/npx，以及 DSH profile 使用的包管理器。需要外部工作台与多路 Worktree 编排时准备 Herdr v22 daemon；需要 ACP 对话或跨模型只读 Judge 时至少安装两个受支持的 ACP 适配器（如 `agy-acp`、`claude-acp`、`codex-acp`、`opencode-acp`）。以下命令在同一个终端执行：

```sh
export DSH_HOME="$HOME/.dsh-test"
node --version
dsh --version
test -f "$DSH_HOME/profiles/web/package.json"
```

首次使用该测试 home 时，用 DSH 初始化标准 web profile，再检查 manifest：

```sh
dsh --profile web --dump-config > /dev/null
```

安装器会将包位置写为 `link:` 依赖。请把 GitHub Release 发布的 tarball（连同 `SHA256SUMS.txt` 校验）安装到持久目录后再运行 `npx`，避免注册路径指向临时下载缓存。使用已发布的 npm registry 包时，可将 tarball 路径替换为 `dsh-fleet@0.7.1`：

```sh
sha256sum -c SHA256SUMS.txt
fleet_release="$HOME/.local/share/dsh-fleet/0.7.1"
mkdir -p "$fleet_release"
cd "$fleet_release"
npm install --no-save /absolute/path/to/dsh-fleet-0.7.1.tgz
npx dsh-fleet --version
```

预期输出 `0.7.1`。若从源码目录直接部署，可用 `node bin/dsh-fleet.mjs` 执行下文子命令，并在运行期间保留该源码目录。

## 2. 预览安装、注册并执行八项诊断

```sh
npx dsh-fleet install --dry-run --dsh-home "$DSH_HOME" --profile web
npx dsh-fleet install --dsh-home "$DSH_HOME" --profile web
```

执行第二行前核对 dry-run 输出的 manifest、profile 和包路径。实际修改前会自动创建 `package.json.bak-*` 备份，请记录备份路径。随后按 profile 惯例解析依赖并运行只读诊断：

```sh
pnpm --dir "$DSH_HOME/profiles/web" install
npx dsh-fleet doctor --dsh-home "$DSH_HOME"
npx dsh-fleet doctor --json --dsh-home "$DSH_HOME"
```

八项只读检查 ID 为 `node`、`dsh-home`、`bundle`（校验 `client.js <= 256,000 B` 且 `client/styles.css <= 24,576 B`）、`herdr-daemon`、`herdr-hooks`、`acp-engines`、`git-gh`、`license`。先清零 `fail` 再验收；根据启用功能决定是否处理 `warn`。

## 3. Worktree 零冲突隔离配置（`.worktreeinclude` 与 APFS CoW）

当使用 1–6 路并行或 Best-of-N Arena 编排且开启 `createWorktrees` 时，`server/herdr/worktree-env.js` 在 Worktree 就绪后自动完成环境隔离：

### `.worktreeinclude` 声明式同步

在仓库根目录可选放置 `.worktreeinclude`（UTF-8，忽略空行与 `#` 注释），将未提交的本地配置安全同步到每个新建 Worktree，并可选在 macOS APFS 卷上以零拷贝方式克隆依赖目录：

```text
# 未跟踪环境文件（仅限仓库内相对路径，严禁 .. / 绝对路径 / .git）
.env.local
.npmrc
config/dev.*.json

# macOS APFS Copy-on-Write 瞬间复用（最多 4 条，非 macOS 或非 APFS 自动安全跳过）
@cow:node_modules
```

安全护栏与上限：
- **路径与符号链接隔离**：拒绝包含 `\0`、前导 `/` / `\` / `~`、Windows 盘符、`..`/`.` 分段或 `.git` 的条目；对源路径与目标路径双端执行 `fs.realpathSync` 校验，阻断符号链接越界（记录 `symlink_escape`）。
- **体积与文件数封顶**：最多同步 `64` 个普通文件，单文件上限 `10 MiB`，总上限 `32 MiB`；绝不覆盖 Worktree 内已跟踪文件（记录 `exists`）。
- **APFS CoW 降级策略**：`@cow:` 仅在 `darwin` 上通过 `cp -cR`（`shell: false`，15 s 超时）执行；失败或在 Linux/非 APFS 卷上直接跳过，**不会**回退为整目录深拷贝。

### 确定性端口与 `.dsh-fleet.lane.env`

当开启端口隔离（默认开启，`portBase` 默认 `3100`，合法范围 `1024..60000`）时，第 `i` 号泳道（`1..6`）自动分配 `PORT = portBase + i * 10`（如 `3110..3160`）并写入 `<worktree>/.dsh-fleet.lane.env`（权限 `0600`）：

```env
FLEET_LANE_INDEX=1
FLEET_PORT_BASE=3110
PORT=3110
COMPOSE_PROJECT_NAME=my_repo_lane_1
```

Fleet 会自动通过 `git -C <worktree> rev-parse --git-path info/exclude` 将 `.dsh-fleet.lane.env` 幂等写入该 Worktree 的本地排除列表，确保完全不污染 `git status`，且在 `POST /herdr/runs/:id/verify` 与受信任 Hook 执行时自动注入到子进程环境变量中。

## 4. 仓库生命周期 Hooks 与 SHA-256 信任流程（`.dsh-fleet.json`）

如需在创建 Worktree 后执行初始化命令或在清理前执行回收命令，可在仓库根目录放置 `.dsh-fleet.json`。**严禁使用 shell 字符串**，仅接受显式 `string[][]` argv 数组（每段最多 `4` 条命令、每条最多 `32` 个参数、零 `\0`，全链路 `shell: false`，setup 超时 `60 s`、teardown 超时 `30 s`）：

```json
{
  "setupArgv": [
    ["node", "scripts/bootstrap-lane.mjs"]
  ],
  "teardownArgv": [
    ["node", "scripts/cleanup-lane.mjs"]
  ]
}
```

**Fail-Closed SHA-256 信任模型**：
1. 首次在带 `.dsh-fleet.json` 的仓库启动编排时，即使勾选 `isolation.runHooks: true`，服务端也**绝不会**静默执行未信任的 Hook，而是计算 `sha256(JSON.stringify({ setupArgv, teardownArgv }))` 并在 Run 对象中返回 `hookNotice: { status: "untrusted", hash, setupArgv, teardownArgv }`。
2. 操作员审阅完整 argv 命令列表后，以 `confirmed: true` 和 `isolation.trustHookHash = <hash>` 显式确认信任。服务端将 `<repoRealPath>: <sha256Hex>` 原子持久化至 `<dataDir>/config.json` 的 `trustedRepoHooks`（最多保留 200 条）。
3. 之后任何对 `.dsh-fleet.json` 的改动都会改变 SHA-256 摘要并自动撤销旧信任，强制重新确认。可通过 `PUT /plugin/fleet/config` 清空或移除对应仓库的 `trustedRepoHooks` 条目以随时撤回信任。

## 5. 核对离线商业授权（可选）

dsh-fleet 核心功能 100% MIT 开源开放，无需授权即可使用全部 ACP、隔离编排、Arena、Judge、Diff/Rewind 与双语能力。商业支持团队可在同一测试 home 激活卖方签发的 `DSHF1` token：

```sh
npx dsh-fleet license status
read -rs fleet_license_key
npx dsh-fleet license verify "$fleet_license_key"
npx dsh-fleet license activate "$fleet_license_key"
unset fleet_license_key
npx dsh-fleet license status
```

验签完全离线完成；文件保存在 `$DSH_HOME/fleet-v2/license.json`（权限 `0600`）。`DSH_FLEET_LICENSE_KEY` 环境变量优先级高于磁盘文件（`source: "env"`）。排查故障时仅分享掩码结果。

## 6. 在 3082 验收（v0.7.x 完整检查表）

启动或按既有服务方式重启测试实例 `3082`：

```sh
DSH_HOME="$HOME/.dsh-test" dsh --profile web --host 127.0.0.1 --port 3082
```

在浏览器完成连接认证后，核对 `/plugin/fleet/health`、`/plugin/fleet/doctor`、`/plugin/fleet/license`：

```sh
curl --fail --silent --show-error http://127.0.0.1:3082/plugin/fleet/health
```

| 验收项 | 预期结果 |
| --- | --- |
| 进程、版本与存储隔离 | `health.version === "0.7.1"`，`dataDir` 位于 `~/.dsh-test/fleet-v2`；`doctor` 返回 8 项检查且零 `fail`；生产 `3081` 进程与 `~/.dsh` 零改动。 |
| 单 SSE 复用与租约归零 | Network 面板仅 1 条 `/plugin/fleet/stream`；切换观察窗格返回对应 frame；关闭页面后 `health.activeViewports === 0`。 |
| 原地 ACP 切换与恢复 | 空闲测试会话可切换至已安装 ACP 引擎并切回原生 DSH；刷新后绑定保持一致。 |
| Worktree 隔离与碰撞雷达 | 启动 2 路 Arena Run：验证 `.worktreeinclude` 同步、`:3110` / `:3120` 端口徽标、`.dsh-fleet.lane.env` 权限 `0600` 且不在 `git status` 中；人为修改两路同一文件后 15 s 内触发碰撞雷达横幅并可一键跳至 Diff。 |
| Diff 高亮、行内批注与 IDE | `Unified \| Split` 视图切换正常且分隔线对齐；点击代码行号添加批注并成功发送至目标泳道；点击 `Open in IDE`（Cursor / VS Code / Zed）正常唤起或返回明确 `ide_not_installed` 提示。 |
| Per-Turn Checkpoints & Rewind | 手动打点或发指令前自动打点；制造脏改动后经二次确认 Rewind，确认自动生成 `pre-rewind` 保护点且 Diff 抽屉自动刷新为回溯后补丁。 |
| 批量验证、跨模型 Judge 与采纳胜者 | 二次确认运行 `verifyArgv` 后各泳道评分卡更新；触发跨模型只读 Judge（隔离 `::ro::` 池）返回结构化结论且不写 DSH 会话库；二次确认 `Adopt Winner` 保留胜者并清理落选 Worktree；后续 `cleanup` 无报错。 |
| 双语切换与脱敏战报卡片 | `⌘K → 设置` 切换 `中文 \| English` 立即生效无溢位；点击「战报 / Receipt」导出 SVG/PNG，确认仅含聚合指标，零本机路径、URL、Prompt 或代码正文。 |
| 回滚演练确认 | 核实 `profiles/web/package.json.bak-*` 与上一版本发行目录均完好可用。 |

生产推广需由管理员在独立变更窗口按正式服务流程执行，使用已通过 3082 验收的同一校验和制品，并提前备份正式 profile 与 `fleet-v2/`。

## 7. 远程 Herdr 与 SSH ControlMaster

1. 在远端主机以运行 Agent 的账号启动 Herdr，确认 `~/.config/herdr/herdr.sock` 与 `python3` 可用。
2. 在 DSH 服务账号下配置 OpenSSH 密钥与主机别名并验证非交互连接：

```sh
ssh -o BatchMode=yes fleet-stage 'command -v python3 && test -S ~/.config/herdr/herdr.sock'
```

3. 在命令面板 → Settings → SSH 远程宿主机启用目标主机。Fleet 使用系统 `ssh`（`ControlMaster=auto`、`ControlPersist=120`、`BatchMode=yes`、`ConnectTimeout=5`），控制 socket 位于 `<dataDir>/ssh/cm-%r@%h:%p`。注意：远程 SSH 泳道自动跳过本地 Worktree 隔离、本地批量验证、本地 Git 检查点与 `open-ide`。

## 8. Git 与一键 PR

在实际持有 checkout 的主机和账号上确认 `git`、`origin` 与 `gh auth status` 就绪：

```sh
git status --short --branch
git remote get-url origin
gh auth status
```

`commit` 会暂存该 Worktree 的全部变更，提交前先在 Diff 抽屉通览改动。`revert-file`、`push`、`create-pr` 与 `commit-push-pr` 均需显式二次确认（`confirmed: true`）。缺少 `gh` 时核心 diff、检查点、Judge 与本地对话仍完全可用。

## 9. 回滚与卸载

1. 先保存各 Worktree 中待保留的修改，备份测试 home 的 profile manifest、lockfile 与 `fleet-v2/`。
2. 在原发行目录先 dry-run 再执行卸载（或恢复对应历史版本的 `package.json.bak-*`）：

```sh
npx dsh-fleet install --uninstall --dry-run --dsh-home "$DSH_HOME" --profile web
npx dsh-fleet install --uninstall --dsh-home "$DSH_HOME" --profile web
```

3. 重新解析该 profile 依赖并重启 `3082`，确认 `/plugin/fleet/health` 已退出（卸载）或回到旧版本（降级）。卸载插件不会删除外部 Herdr Worktree；如需清除本地授权，在同一 `DSH_HOME` 运行 `npx dsh-fleet license clear`。

## 10. 常见故障排查

| 现象 | 定位与处理 |
| --- | --- |
| `install` 找不到 profile 或重启仍为旧版本 | 核对服务账号下的 `DSH_HOME`、profile 是否初始化、注册的 `link:` 路径是否可解析，并重新执行依赖安装与服务重启。 |
| `health` 返回 404 或 403 | 404 检查 Cordis bundle 注册与依赖解析；403 在已登录的同源浏览器访问，核对宿主连接认证。 |
| `hookNotice: untrusted` 未执行 `.dsh-fleet.json` | 属预期 fail-closed 行为：审阅 `setupArgv`/`teardownArgv` 并在 UI 二次确认信任新哈希；任何文件修改后均需重新信任。 |
| 检查点返回 `skipped: true`（`repo_too_large_or_timeout`） | 未跟踪文件超过 `500` 个或体积超过 `50 MiB` 或超过 `5 s` 熔断；清理大体积未忽略产物并完善 `.gitignore` 后重试。 |
| Rewind 返回 410 `checkpoint_gc_missing` | 对应游离 `git write-tree` 对象已被 Git GC 回收；无法回溯该历史点，可选择较近检查点或 Git 历史恢复。 |
| Judge 返回 `400 judge_engine_unavailable` 或 `408 judge_timeout` | 确认至少安装并探测通过一个可用 ACP 引擎（建议安装两个不同家族以实现真正跨模型审查）；超时 90 s 后会自动发送 `sessionCancel`，可缩小单次 Diff 后重试。 |
| `open-ide` 返回 `400 ide_not_installed` | 目标 IDE CLI（`cursor` / `code` / `zed`）不在 DSH 服务进程的 `PATH` 中；在对应 IDE 内安装 Shell Command 后重启宿主。 |
| `revision_conflict`（409）或 `429 rate_limited` | 重新读取目标 frame 核对最新终端画面后再发指令；429 降低触发频率（验证 3 s、Judge 5 s、检查点 1 s）。 |
| Run 清理后有残留 | 逐路检查 `results[].closed`、`worktreeRemoved` 与 `error`；归档成功不保证所有外部资源均已移除。 |

完整端点字段与错误码见 [技术规格](SPEC.md)，版本演进与后续规划见 [路线图](ROADMAP.md)。
