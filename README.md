# dsh-fleet

English | [简体中文](README.zh-CN.md)

A plugin for **DeepSeek Shell Host (DSH)** that combines **4.9 ms in-place ACP engine switching** (native DSH, Antigravity, Claude Code, Codex, OpenCode) with a **1–6 lane isolated Git worktree control plane**—complete with Best-of-N Arena racing, read-only cross-model Judge reviews, syntax-highlighted Split Diff with inline comments, per-turn Git checkpoint rewind, bilingual EN/ZH UI, and redacted shareable Run Receipt Cards.

**Try it in 30 seconds (no install required):** [Live Interactive Playground](https://yeisme.github.io/dsh-fleet/) — switch engines in place, trigger File-Lease Collision Radar, judge a Best-of-N Arena, send inline diff review comments, and rewind a Git checkpoint directly in your browser.

## Quickstart

Requires **Node.js 22+**, an initialized **DSH** web profile, and at least one ACP adapter (or **Herdr v22** for multi-lane external worktrees). Keep staging (`~/.dsh-test`, port `3082`) separate from production (`~/.dsh`, port `3081`).

```sh
# 1-liner: register dsh-fleet into a staging DSH web profile and run all 8 read-only diagnostics
DSH_HOME="$HOME/.dsh-test" npx dsh-fleet install --profile web && DSH_HOME="$HOME/.dsh-test" npx dsh-fleet doctor
```

Or run step-by-step with a dry-run preview and license check:

```sh
export DSH_HOME="$HOME/.dsh-test"
npx dsh-fleet --version
npx dsh-fleet install --dry-run --profile web
npx dsh-fleet install --profile web
pnpm --dir "$DSH_HOME/profiles/web" install
npx dsh-fleet doctor
npx dsh-fleet license status
```

Reload DSH on `127.0.0.1:3082`, sign in, and verify `/plugin/fleet/health` reports `"version": "0.7.1"` with `dataDir` under `$DSH_HOME/fleet-v2`. Full tarball installation, `.worktreeinclude` isolation, SHA-256 repo hooks, SSH ControlMaster, and rollback instructions are in [Deployment & Rollback](docs/DEPLOYMENT.md).

## What v0.7 Ships

| Capability | Engineering Design |
| --- | --- |
| **4.9 ms In-Place ACP Switching** | Switch native DSH models, Antigravity (dual-level base model + reasoning effort), Claude Code, Codex, or OpenCode inside the same conversation without changing global defaults. Backed by a warm stdio JSON-RPC pool, cached catalogs, portable JSON/Markdown export, delta handoff reconciliation, and explicit session fork. |
| **1–6 Lane Zero-Conflict Worktree Isolation** | Launch parallel lanes on linked Git worktrees with `.worktreeinclude` safe sync (`realpathSync` confined, 64 files / 10 MiB / 32 MiB caps), deterministic lane ports & Compose prefixes (`.dsh-fleet.lane.env` `0600`, auto-added to Git `info/exclude`), macOS APFS Copy-on-Write (`@cow:` via `cp -cR`, `shell: false`), SHA-256 trusted `.dsh-fleet.json` hooks, and a 15 s **File-Lease Collision Radar** pushed over the single SSE stream. |
| **Best-of-N Arena & Read-Only Cross-Model Judge** | Race 2–6 engines against one shared prompt (`mode: "arena"`), run confirmed argv batch verification (`POST /herdr/runs/:id/verify`, concurrency 3, `shell: false`), and invoke an independent **Cross-Model Judge** (`POST /herdr/judge`) in an isolated read-only ACP pool (`::ro::`, `writeTextFile: false`, every permission prompt rejected). Send findings back to the lane in one click or run confirmed `adopt-winner` cleanup on losing worktrees. |
| **Syntax/Split/Inline-Comment Diff & Per-Turn Rewind** | Zero-dependency React syntax tokenizer (no `dangerouslySetInnerHTML`), `Unified \| Split` diff view, clickable line-level inline comments dispatched back to the lane via `/herdr/act`, one-click Commit / Push / PR, whitelisted **Open in IDE** (`cursor`, `code`, `zed` via server-resolved `uid`), and zero-pollution **Git Checkpoints** (`git write-tree` on a temp `GIT_INDEX_FILE` with a 5 s / 500-file / 50 MiB circuit-breaker and mandatory automatic `pre-rewind` safety backup). |
| **Bilingual EN/ZH UI & Redacted Receipt Card** | Instant English / Chinese toggle in `⌘K → Settings` (auto-detected from host/browser locale, zero page reload) and an `840×440` Obsidian Dark SVG/PNG **Run Receipt Card** exporting aggregate metrics (lane count, engine mix, elapsed time, diff totals, verify ratio, zero-collision badge) with strict redaction: zero filesystem paths, repo URLs, secrets, prompts, or code snippets. |

## Verified Benchmarks & Engineering Budgets

Measured on merged v0.7.0 `main` (`7e49249`) and enforced continuously by `bun run check`, `bun run test`, and `bun run release:check`:

| Metric | Measured Baseline | v0.7 Budget / Invariant |
| --- | --- | --- |
| Optimistic engine switch (DSH ↔ AGY) | **4.9 ms** (selection switch, `a4e08be`) | Selection latency only; model first-token latency timed separately |
| 100-item AGY history query | **3.79 ms cold / 1.51 ms warm** (`a4e08be`) | Indexed mtime scan; live ACP query opt-in (`live=1`) |
| Built client bundle (`client.js`) | **192,000 B** (current ACP session-sync build) | Soft budget **≤ 192,000 B** (hard builder cap `256,000 B`) |
| Stylesheet (`client/styles.css`) | **24,542 B** (current build; `22,552 B` on `7e49249`) | **≤ 24,576 B**, zero `backdrop-filter`, zero native `<select>`, zero UI emoji |
| Core source (`bin + server + client + shared`) | **9,102 LOC** (current worktree; `bin` 130, `server` 5,852, `client` 2,733, `shared` 387) | **≤ 9,800 LOC** |
| Automated verification | **118/118 tests passing** in the current release check | 100% pass across ACP, Herdr, isolation/judge/rewind, CLI/license & hygiene suites |
| Live transport & isolation | **1** SSE stream / tab · **0** DSH DB writes | **0** `server/acp/*` imports in `server/herdr/*` (`shared/transcript-decoder.js`), **100%** `shell: false` |

Every `/plugin/fleet/*` route is protected by DSH `connection.requestRejection` (HTTP 403 on unauthorized requests) and a 64 KiB JSON body cap. All Git, `gh`, SSH, IDE, `cp -cR`, hook, and verify subprocesses execute strictly with explicit argv arrays and `shell: false`.

## Keyboard Shortcuts & Slash Commands

| Entry | Behavior |
| --- | --- |
| `⌘K` / `Ctrl+K` | Open Command Palette (jump, inbox, create parallel/arena run, import, handoff, settings, EN/ZH language toggle). |
| `↑` / `↓`, `Enter` | Navigate Inbox or Jump results; `Enter` executes. In composer: `Enter` sends, `Shift+Enter` inserts newline. |
| `Esc` / `Ctrl+Shift+Esc` | Dismiss overlays or cancel rename; `Ctrl+Shift+Esc` releases terminal keyboard capture. |
| `/fleet-import [query]` | Search external history or upload portable JSON, JSONL, Markdown, or text (up to 2 MiB). |
| `/fleet-handoff` | Export portable JSON/Markdown, build a 12 KiB handoff summary, fork, or dispatch to local AGY. |
| `/fleet-engine <agy\|claude\|codex\|opencode\|dsh>` | Switch the current conversation engine in place or fork from a read-only legacy session. |

## Documentation Map

| Document | Purpose |
| --- | --- |
| [Technical Specification](docs/SPEC.md) | Complete REST/SSE wire contracts (including all 7 v0.7 endpoints), Arena/Isolation/Judge/Checkpoint semantics, threat model, and verification gates |
| [Architecture](docs/ARCHITECTURE.md) | Process topology, strict 0-import module boundary, storage ownership, and measured size baselines |
| [Deployment & Rollback](docs/DEPLOYMENT.md) | Staging install, `.worktreeinclude`, SHA-256 trusted `.dsh-fleet.json` hooks, SSH ControlMaster, v0.7 checklist, and rollback |
| [Roadmap](docs/ROADMAP.md) | Delivered milestones (`v0.2`–`v0.7.1`) and post-v0.7 plan (`v0.8.0` ACP v2, `v0.9.0` Mobile PWA/IM, `v1.0.0 GA`) |
| [Changelog](CHANGELOG.md) | Versioned history of features, fixes, and commit references |

To preview the interactive showcase site locally from a source checkout:

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

## License

Plugin source code is released under the **MIT License**. All core ACP switching, parallel worktree orchestration, Arena, Cross-Model Judge, Diff/Rewind, and bilingual workflows are open with no paywall. An optional offline Ed25519 license layer (`DSHF1`) is included for teams requiring organization attribution, seat metadata, and priority support agreements.
