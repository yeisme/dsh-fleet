# dsh-fleet

**Unified Native ACP Conversations + Parallel Multi-Lane Fleet Orchestration & One-Click PR Workbench for DSH.**

`dsh-fleet` (`v0.5.0`) turns DeepSeek Shell Host (DSH) into a fast, low-overhead multi-agent control plane modeled after Linear, T3 Code, and Cindy. Switch any conversation between native DSH models and local ACP coding engines in milliseconds, orchestrate 2–6 parallel external agents in isolated Git Worktrees from a single Mission Board, triage approvals or broadcast prompts across all lanes, and review diffs or ship with one-click Commit / Push / PR — without ever polluting DSH's session store.

---

## Highlights & Benchmarks

| Capability | Design | Measured Performance |
| --- | --- | --- |
| **0ms Optimistic Engine Swap** | `DSH Native <-> AGY / Claude Code / Codex / OpenCode` in place via warm `AcpProcessPool` + cached model catalogs | **< 5 ms** UI switch (`4.9 ms` measured) |
| **Parallel Fleet Run Board** | Cindy Orca-style `会话 \| 编排 (N)` switch, 1-click multi-lane Worktree presets (1–6 lanes), live progress bar, broadcast prompt, bulk interrupt, two-click cleanup, and inline 1-click approval triage | Real-time `herdr:runs` push on single SSE |
| **One-Click Commit / Push / PR** | Slide-out dual-gutter Diff drawer (`old \| new`), live `PR #N` (`OPEN`/`DRAFT`/`MERGED`) pills, two-click file revert, inline commit, and 4s-armed two-click `Push` & `Commit → Push → PR` with Toast link | Cached 2 s per-`cwd` summary, zero shell interpolation |
| **In-Memory History Index** | Incremental `mtime` index across AGY, Claude Code, and Codex transcripts with instant preview & import | **1.51 ms** hot / **3.79 ms** cold (100 sessions) |
| **Single Multiplexed SSE** | One `/plugin/fleet/stream` channel for ACP snapshots, bindings, Herdr fleet state, parallel runs, and watched viewport frames | **1** SSE connection per tab (0 leases on close) |
| **Push-Driven External Agents** | Native Herdr `events.subscribe` Unix socket push + byte-offset `fs.watch` transcript tailing (zero polling) | Real-time frame push + 30 ms burst coalescing |
| **Live Diagnostics & Warm Pool** | 3-card runtime telemetry in `Cmd+K -> Settings` (Herdr push, ACP warm pool with 1-click flush, history index) + per-engine CLI probe | Sub-millisecond telemetry snapshot |
| **Lean Client Footprint** | Zero `backdrop-filter`, zero native `<select>`, zero UI emoji, 100% Light & Obsidian Dark contrast parity | **`client.js` 117.3 KiB** · **`styles.css` 16.4 KiB** |

---

## 1-Minute Installation in DSH

### 1. Clone or install into your DSH plugin workspace

```bash
git clone https://github.com/yeisme/dsh-fleet.git
cd dsh-fleet
bun run build:client
```

Or install from npm tarball:

```bash
npm install dsh-fleet
```

### 2. Enable the plugin in DSH

Link or place `dsh-fleet` in your DSH plugins directory (DSH reads `package.json`, `index.js`, `client.js`, and `cordis.patch.yml` automatically):

```bash
# Example: symlink into local DSH plugin folder
ln -s "$(pwd)" "$DSH_HOME/plugins/dsh-fleet"
```

Restart DSH and verify the plugin health endpoint:

```bash
curl -s http://127.0.0.1:3081/plugin/fleet/health
# {"ok":true,"version":"0.5.0","uptimeSec":...,"activeViewports":0}
```

### 3. Optional: Connect Herdr for External Agents

For the T3 Code external agent workbench, ensure the local Herdr daemon is running (or add remote SSH hosts in `Cmd+K -> Settings`):

```bash
herdr integration status && ls ~/.config/herdr/herdr.sock
```

---

## Keyboard Shortcuts & Slash Commands

### Keyboard Shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `⌘K` / `Ctrl+K` | Global (Desktop & Web fallback) | Toggle unified **dsh-fleet Command Palette** (`Jump`, `Import`, `Handoff`, `Create`, `Settings`) |
| `↑` / `↓` | Workbench Inbox & Jump list | Navigate agents / palette items |
| `Enter` | Workbench Inbox / Composer | Select agent / send prompt (`Shift+Enter` for newline) |
| `Esc` | Palette / Header Popover / Inline Rename | Close overlay or cancel rename (strictly `0 DOM` when closed) |
| `Ctrl+Shift+Esc` | Unbound Terminal Canvas | Release captured keyboard focus |

### Conflict-Free Slash Commands

`dsh-fleet` never overrides built-in DSH commands (such as `/export`):

- `/fleet-import [query]` — Open history search & portable file import (`.json`, `.md`, `.jsonl`, `.txt`, up to 2 MiB)
- `/fleet-handoff` — Open portable export (`12 KiB` handoff summary, Markdown, `dsh-fleet-chat.v1` JSON), engine fork, and local AGY dispatch
- `/fleet-engine <agy|claude|codex|opencode|dsh>` — Hot-swap or fork the current conversation to another engine

---

## Architecture Overview

`dsh-fleet` operates on two strictly isolated backend tracks unified over a single multiplexed SSE stream and an 8-slot Light/Dark DSH client:

```text
+-----------------------------------------------------------------------+
| DSH Web / Desktop Client (client.js 117.3 KiB · Light & Dark Obsidian)|
| - Active-Engine Header Popover + 12px Sidebar Glyph (0 DOM on native) |
| - Cindy Parallel Fleet Run Board (会话 | 编排 · Worktree · 1-Click PR)|
| - T3 Code 3-Zone Workbench + Dual-Gutter Diff Drawer & Push/PR Flow   |
| - Unified Cmd+K Command Palette (Single & Multi-Lane Run Launcher)    |
| - Non-Intrusive Bottom-Right Toast Portal (0 DOM when empty)          |
+-----------------------------------+-----------------------------------+
                                    | 1x SSE (/plugin/fleet/stream) + REST
+-----------------------------------v-----------------------------------+
| server/index.js — Auth Guard (403), Multiplexed SSE & Watch Leases    |
+-------------------+-----------------------------------+---------------+
| Track 1: ACP Core |                                   | Track 2: Herdr|
| server/acp/*      |                                   | server/herdr/*|
| - AcpRuntime      |  ctx.llm.registerAdapter          | - HerdrHub    |
| - AcpProcessPool  |  (warm processes, <=4, 10m TTL)   | - FleetRuns   |
| - HistoryIndex    |  (mtime incremental, <2ms hot)    | - Tailer      |
| - Handoff & Fork  |  (12 KiB delta + AGY dispatch)    | - Transport   |
+-------------------+                                   +---------------+
                                                          ZERO-WRITE DSH
```

### Track 1: Unified Native ACP (`server/acp/*`)
- Registers directly through DSH's official `ctx.llm.registerAdapter` and `ctx.agents.create`, exposing full `LlmResolvedModelInfo` (`contextWindow`, `defaultMaxTokens`, `inputModalities`, per-model `reasoning.efforts`), structured tool audit lines inside reasoning blocks, and native `ctx.approval` bridging.
- Maintains a bounded warm process pool (`AcpProcessPool`) keyed by `${presetId}::${canonicalCwd}` with persistent catalog caching (`catalog-cache.json`), `warmReady` indicators, 1-click pool flush (`POST /plugin/fleet/acp/pool/flush`), and thread reset (`POST /plugin/fleet/acp/sessions/:id/reset-thread`).

### Track 2: Push-Driven Herdr Workbench & Parallel Runs (`server/herdr/*`)
- Connects to local Herdr via a single Unix socket `events.subscribe` stream and remote hosts via SSH `ControlMaster` (disabled remotes never fall back to local).
- Orchestrates multi-lane parallel runs (`GET/POST /plugin/fleet/herdr/runs`, `POST /runs/:id/action`, `DELETE /runs/:id`, pushed live on `herdr:runs`) with isolated Git Worktree creation, broadcast prompts, bulk interrupt, and two-click pane/worktree cleanup.
- Binds transcripts strictly by verified identity paths (`realpathSync` confined to `~/.claude`, `~/.codex`, `~/.gemini`, `~/.pi`) with incremental byte-offset `fs.watch` tailing.
- Pushes cached `diffSummary` counts and `pr` status on `herdr:frame`, supporting interactive `POST /plugin/fleet/herdr/git` (`commit`, `revert-file`, `push`, `create-pr`, `commit-push-pr`) directly from the right slide-out review drawer.

---

## Security & Zero-Write Guarantees

- **Strict Zero-Write Invariant (`server/herdr/*`)**: Enforced by both static hygiene tests and runtime isolation — Herdr modules never import ACP modules and never touch DSH session or workspace persistence.
- **Zero Shell Interpolation (`shell: false`)**: All Git, Herdr, SSH, and ACP child processes execute via `execFile` / `spawn` with `shell: false` and explicit argument arrays.
- **Path & Action Confinement**: `revert-file` rejects absolute paths, `..` traversal, and null bytes, verifies resolution inside `cwd`, and requires `confirmed: true` (two-click UI guard); `close-pane` likewise requires `confirmed: true`.
- **Write Policy Enforcement**: Configurable `read-only` (blocks all mutations with HTTP 403 and disables write controls in the UI), `dsh-only`, and `all` policies, paired with dual-bucket rate limiting and `expectRevision` 409 conflict protection.
- **Host Auth & Atomic Storage**: Every `/plugin/fleet/*` route enforces DSH `ctx.connection.requestRejection(req)` (HTTP 403), and config/bindings persist atomically with fail-closed corruption backups.

---

## Development & Verification

```bash
# Build production client bundle (client/main.js -> client.js)
bun run build:client

# Verify bundle freshness, byte caps, CSS caps, host seeds, and hygiene guards
bun run check

# Run full unit, integration, SSE lease, and hygiene test suite
bun run test

# Inspect published npm tarball contents
npm pack --dry-run
```

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the full internal architecture specification and wire contracts.

## License

MIT © Yeisme
