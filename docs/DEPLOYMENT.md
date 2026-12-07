# dsh-fleet v0.6.0 部署与回滚

目标环境是一个已经初始化的 DSH Web profile。以下流程在 **`~/.dsh-test`、127.0.0.1:3082** 验证集成后的 v0.6.0 包。保留生产 `~/.dsh`、3081 及其进程。安装器管理 profile 注册；依赖解析、宿主启动和端到端验收分别检查。

## 1. 选定包、profile 与运行账号

准备 DSH CLI、Node.js 22 或更新版本、npm/npx，以及 DSH profile 使用的包管理器。需要外部工作台时准备 Herdr v22 daemon；需要 ACP 对话时至少安装一个对应的适配器。以下命令在同一个终端运行。

```sh
export DSH_HOME="$HOME/.dsh-test"
node --version
dsh --version
test -f "$DSH_HOME/profiles/web/package.json"
```

首次使用该测试 home 时，用 DSH 初始化标准 web profile，再检查 manifest。下面的命令输出组合配置后退出。

```sh
dsh --profile web --dump-config > /dev/null
```

安装器会把包的位置写为 `link:` 依赖。把交付的 tarball 安装到持久目录，在该目录运行 npx，避免注册路径依赖临时下载缓存。将示例路径换成实际收到的文件；使用已发布的 registry 包时，可将路径换成 `dsh-fleet@0.6.0`。

```sh
fleet_release="$HOME/.local/share/dsh-fleet/0.6.0"
mkdir -p "$fleet_release"
cd "$fleet_release"
npm install --no-save /absolute/path/to/dsh-fleet-0.6.0.tgz
npx dsh-fleet --version
```

预期输出 `0.6.0`。若从已合流的源码发行目录部署，可用 `node bin/dsh-fleet.mjs` 执行下文同一组子命令，并在使用期间保留该源码目录。文档分支的起点 `5e61ddd` 只包含 v0.5.0 运行时。

## 2. 预览安装、注册并解析依赖

```sh
npx dsh-fleet install --dry-run --dsh-home "$DSH_HOME" --profile web
npx dsh-fleet install --dsh-home "$DSH_HOME" --profile web
```

在执行第二行前核对 dry-run 列出的 manifest、profile 和包路径。应指向测试 home 的 `profiles/web/package.json` 和上一步保留的发行目录。Dry-run 只显示改动；实际修改前保存 `package.json.bak-*`。记录输出的备份路径。DSH 通过 profile 解析包，通过 `cordis.patch.yml` 装载插件。如果是 pnpm 管理的 profile，按该 profile 的惯例使新依赖可解析，再启动宿主。

```sh
pnpm --dir "$DSH_HOME/profiles/web" install
npx dsh-fleet doctor --dsh-home "$DSH_HOME"
npx dsh-fleet doctor --json --dsh-home "$DSH_HOME"
```

核对 `overall`、`summary` 和每一项 `status/detail/fix`。八个检查 ID 是 `node`、`dsh-home`、`bundle`、`herdr-daemon`、`herdr-hooks`、`acp-engines`、`git-gh`、`license`。修复 fail 后再验收；根据实际购买和使用的功能决定如何处理 warn。例如，仅使用 ACP 的用户可以继续使用本地对话，使用并行编排则需先打通 Herdr。安装了适配器后，在 Settings 里对目标引擎执行 probe，再发送一次测试对话。

## 3. 核对商业授权

Community 可直接运行核心功能。Pro/Team 用户在同一个测试 home 激活卖方签发的 DSHF1 token。下面的 Bash/zsh 命令从终端隐藏读取 token，避免直接把密钥写入 shell 历史。

```sh
npx dsh-fleet license status
read -rs fleet_license_key
npx dsh-fleet license verify "$fleet_license_key"
npx dsh-fleet license activate "$fleet_license_key"
unset fleet_license_key
npx dsh-fleet license status
```

先检查 verify 的 `valid`、`org`、`seats` 和 `expiresAt`，通过后再运行 activate。验签在本地完成；正常文件激活显示 `status: active`、`source: file`。文件保存于 `$DSH_HOME/fleet-v2/license.json`，权限应为 `0600`。无授权或到期时回到 Community。服务账号若通过环境提供授权，检查返回的 `source: env`；清除文件不会移除服务环境。诊断或报障只发送掩码结果，保管好包含授权文件的备份。

## 4. 在 3082 验收

在测试用工作目录启动宿主。如果 3082 已由测试服务管理，用该服务原有的重启方式加载新 profile。

```sh
DSH_HOME="$HOME/.dsh-test" dsh --profile web --host 127.0.0.1 --port 3082
```

在浏览器完成该 DSH 实例的连接认证。同源打开 `/plugin/fleet/health`、`/plugin/fleet/doctor`、`/plugin/fleet/license`。已授权的终端也可读取以下 URL；匿名请求可能得到 403。

```sh
curl --fail --silent --show-error http://127.0.0.1:3082/plugin/fleet/health
```

| 验收操作 | 应观测到的结果 |
| --- | --- |
| 核对进程和配置 | health 的 `version` 为 `0.6.0`，`dataDir` 对应测试 home 的 `fleet-v2`；doctor 与 license 显示同一环境。 |
| 打开一个工作台并选中测试窗格 | 浏览器 Network 仅一条 Fleet stream；watch 返回该窗格 UID 和 frame。关闭后 lease 数回到打开前水平。 |
| 切换空闲的测试会话 | 仅该会话更新引擎；可切回原生。设置中能区分已安装引擎、缓存目录和活动进程。 |
| 在专用测试仓库创建并行 run | 每路都有独立状态和实际 pane/worktree ID，失败泳道保留可检查的结果。用 diff 核对每路 checkout。 |
| 复核回滚能力 | 找到对应 manifest 备份，记录发行目录和上一版本的路径。 |

生产推广由生产管理员单独安排。使用经过 staging 验证的同一包、备份正式 profile 和 Fleet 数据、核对实际服务账号与 DSH home，再在变更窗口按正式服务流程加载并复核健康状态。本流程的测试命令始终指向 3082。

## 远程 Herdr 与 SSH ControlMaster

1. 在目标主机上用运行 Agent 的账号启动 Herdr，确保该账号可访问 `~/.config/herdr/herdr.sock` 和 `python3`。本机 socket 默认同名，可用 `HERDR_SOCKET` 指定；远端转发读取登录账号的默认 socket。
2. 在 DSH **服务账号** 下配置 OpenSSH 身份文件、主机别名或端口，核对主机指纹并完成首次连接。用实际 SSH 别名替换下面的 `fleet-stage`。测试非交互登录和目标依赖。
3. 在命令面板 → Settings → SSH 远程宿主机填写名称、主机/别名和用户并启用；也可采纳 Herdr 发现的机器。选择该主机后，检查 `/herdr/state` 中的机器状态、远端 UID 和远端路径，再发送输入。

```sh
ssh -o BatchMode=yes fleet-stage 'command -v python3 && test -S ~/.config/herdr/herdr.sock'
```

Fleet 使用系统 `ssh`，设置 `ControlMaster=auto`、`ControlPersist=120`、`BatchMode=yes` 和 `ConnectTimeout=5`，控制 socket 位于 `<dataDir>/ssh/cm-%r@%h:%p`。确保服务账号可以创建该目录。若对端只有非默认端口，可在 SSH 别名中设置 `Port`，或在 `sshHosts[]` 中设置 `port`。停用远端后，用该 UID 发起写操作会被拒绝。远端状态约每 4 s 刷新，观察中的远端画面约每 2 s 刷新。

## Git 与一键 PR

在**实际持有 checkout 的主机和账号**上准备 Git、可访问的 `origin`、有提交身份的工作分支和已授权的 GitHub CLI。以下检查在目标测试仓库运行。若 gh 尚未登录，在该账号的交互式终端运行 `gh auth login`。

```sh
git status --short --branch
git remote get-url origin
gh auth status
```

在 Inspector 核对整个 worktree 的文件和分支。Fleet 的提交会暂存该 checkout 的全部变更。`Push` 推送当前分支；`创建 PR` 也会先推送再查找已有 PR；组合操作可能依次产生本地提交、远端分支、PR 三种结果。在专用测试远端明确确认后才执行发布动作。若建 PR 失败，先检查 `git log -1`、远端分支和 `gh pr view`，补做失败的一步。缺少 gh 或权限时，核心 diff 和本地对话仍可使用。

## 回滚与卸载

1. 保存待交付的 worktree 修改。备份测试 home 的 profile manifest、同目录 lockfile（如有）和 `fleet-v2/`。保留当前及前一版本的安装目录，保护备份中的授权和 SSH 配置。
2. 仅撤销 Fleet 注册时，在原来的发行目录运行下面的命令。若回退至旧版本，请使用对应历史备份核对旧的包路径和 bundle 列表。如果备份之后有人修改过 profile，只恢复 Fleet 对应的条目。
3. 重新解析该 profile 的依赖，重新加载 3082。卸载后登录原测试实例，确认 Fleet 路由/面板已退出；降级则核对 health 的旧版本及原来的 DSH 会话。卸载注册与清理外部 worktree 是两项独立操作。

```sh
npx dsh-fleet install --uninstall --dry-run --dsh-home "$DSH_HOME" --profile web
npx dsh-fleet install --uninstall --dsh-home "$DSH_HOME" --profile web
```

如需移除落盘授权，在同一发行目录及 DSH home 运行 `npx dsh-fleet license clear`。清理 run 的「删除工作树」会请求强制移除 linked worktree；不要用它回滚插件安装。

## 常见故障

| 现象 | 如何定位和处理 |
| --- | --- |
| install 找不到 profile 或重启仍为旧版本 | 在服务账号下核对 `DSH_HOME`、profile 是否初始化、注册的 link 是否可解析。用相同 home 和 profile 重新 dry-run。 |
| doctor 可运行，health 为 404/403 | 404 时检查 DSH bundle 注册与依赖解析；403 时使用已登录的同源浏览器，核对连接认证。 |
| doctor HTTP 200，界面仍显示故障 | 读取 `overall` 与 `checks[].status`；200 表示诊断报告生成成功。 |
| `herdr-daemon` / `herdr-hooks` 警告 | 检查 daemon、socket 所有者与服务环境。用 `herdr integration status` 核对目标集成，在 Settings 安装需要的 hook。 |
| SSH 登录正常，远端无画面 | 用相同账号验证 BatchMode、远端 python3 与 socket、控制 socket 路径长度及权限。检查该 UID 对应的主机是否启用。 |
| `revision_conflict` / 429 | 重新读取目标 frame、核对当前审批或命令，决定是否重发。429 时降低发送速率。 |
| run 清理后有残留 | 逐路检查 `results[].closed/worktreeRemoved/error`；归档成功不保证资源均已清理。 |
| license 显示 expired / invalid | 核对系统时间和签发方、检查状态来源；替换为有效 token。仅管理员在受控轮换时设置 `DSH_FLEET_LICENSE_PUBKEY`。 |

完整字段与状态枚举见 [技术规格](SPEC.md)，发行条件见 [路线图](ROADMAP.md)。
