# Changelog

Entries use Keep a Changelog categories and newest-first ordering. Dates below reflect repository milestone dates.

## [0.7.1] - 2026-12-08

### Added

- Global-first English `README.md` with complete Chinese companion `README.zh-CN.md` (both included in the published npm tarball).
- Lightweight in-plugin bilingual EN/ZH UI switcher (`client/i18n.js`) with automatic host/browser locale detection and zero-reload switching in `⌘K → Settings`.
- Shareable Obsidian Dark Run Receipt Card (`client/receipt-card.jsx`, `840×440` SVG + offscreen canvas PNG export) summarizing run mode, lanes, engine mix, elapsed time, diff totals, verify ratio, and collision status with strict zero-path/zero-secret/zero-code redaction.
- Automated Tag-driven GitHub Release CI (`.github/workflows/release.yml`) validating tag/version alignment, running full build/check/test/`release:check` gates, packing `dsh-fleet-<version>.tgz` + `SHA256SUMS.txt`, publishing GitHub Releases, and supporting optional npm publish when `NPM_TOKEN` is configured.

### Changed

- Upgraded `docs/SPEC.md`, `docs/ARCHITECTURE.md`, `docs/DEPLOYMENT.md`, and `docs/ROADMAP.md` to v0.7.1 wire parity (all 7 v0.7 endpoints, Arena/Isolation/Judge/Checkpoint contracts, `.worktreeinclude` & SHA-256 `.dsh-fleet.json` trusted hooks guide, and post-v0.7 roadmap through `v1.0.0 GA`).
- Aligned package, CLI, doctor, health, and ACP `clientInfo` version to `0.7.1`, and expanded `scripts/release-check.mjs` to enforce `README.zh-CN.md` inclusion and `.github/` exclusion in `npm pack`.

## [0.7.0] - 2026-12-08

### Added

- Zero-conflict Worktree Environment Isolation (`server/herdr/worktree-env.js`): `.worktreeinclude` safe sync (`realpathSync` containment, 64 files / 10 MiB / 32 MiB caps), opt-in macOS APFS Copy-on-Write (`@cow:` via `cp -cR`, `shell: false`), deterministic lane ports & Compose prefixes (`.dsh-fleet.lane.env` `0600` + Git `info/exclude`), and SHA-256 trusted `.dsh-fleet.json` setup/teardown hooks (`10c1a34`).
- Live 15 s **File-Lease Collision Radar** in `FleetRunManager` (`server/herdr/runs.js`) pushed over the existing `herdr:runs` SSE event with zero extra HTTP polling and backward-compatible `diffSummary` frames (`10c1a34`).
- **Best-of-N Arena** mode (`mode: "arena"`, shared `taskPrompt`, `verifyArgv`, `POST /plugin/fleet/herdr/runs/:id/verify` with `confirmed: true` and concurrency 3, per-lane scorecards, and confirmed `adopt-winner` loser cleanup) (`10c1a34`, `79aeffe`).
- **Per-Turn Git Checkpoints & Safe Rewind** (`server/herdr/checkpoints.js`, `GET /herdr/checkpoints`, `POST /herdr/checkpoints/capture`, `POST /herdr/checkpoints/rewind`): zero-pollution temp `GIT_INDEX_FILE` + `git write-tree` snapshots, 5 s / 500-file / 50 MiB large-repo circuit-breaker, automatic `pre-prompt` capture, and mandatory `pre-rewind` safety snapshot before restoring (`10c1a34`, `79aeffe`).
- **Cross-Model Read-Only Judge** (`server/herdr/judge.js`, `GET/POST /herdr/judge`): pure DI from `server/index.js`, isolated read-only ACP process pool (`::ro::`, `writeTextFile: false`, every permission request rejected), 64 KiB priority-sorted diff + 4 KiB verify tail, structured JSON verdict/findings with 1-click send-fix (`10c1a34`, `79aeffe`).
- Safe **Open in IDE** (`POST /plugin/fleet/herdr/open-ide`): whitelisted `cursor`, `code`, `zed` launched with `shell: false` against server-resolved local agent `cwd` only (`10c1a34`, `79aeffe`).
- Zero-dependency React syntax-highlighted `Unified | Split` Diff drawer (`client/diff-highlight.js`, zero `dangerouslySetInnerHTML`) with clickable line-level inline review comments sent directly to the target lane (`79aeffe`).
- Zero-install 30-second interactive playground on `site/` (`https://yeisme.github.io/dsh-fleet/`) (`564b52a`) and backend test suite `test/v07-isolation-judge-rewind.test.mjs` (`10c1a34`).

### Changed

- Moved pure transcript decoding from `server/acp/transcript-decoder.js` to `shared/transcript-decoder.js` and tightened `test/server-hygiene.test.mjs` to enforce strictly **zero** imports from `server/acp/*` across all `server/herdr/*.js`, zero `dangerouslySetInnerHTML`, zero UI emoji, and zero raw `fetch`/`EventSource` outside `client/sdk.js` (`10c1a34`).
- Updated v0.7 soft engineering budgets to `client.js <= 180,000 B` (hard `256,000 B`), `client/styles.css <= 24,576 B`, and core source `<= 9,800 LOC`. Measured on merged `7e49249`: `client.js` `165,409 B`, `client/styles.css` `22,552 B`, core source `8,562 LOC`, `38/38` tests passing. See [verification gate matrix](docs/SPEC.md#verification-gate-matrix).

### Fixed

- Reloaded Diff automatically after Checkpoint Rewind, locked the Split Diff 50/50 vertical divider, prevented Judge finding card overlap, preserved quoted arguments in `verifyArgv` formatting, and skipped already-discarded or removed worktrees during post-adopt run cleanup (`cb56be2`, `cf1f511`, merged at `7e49249`).

## [0.6.0] - 2026-12-08

### Added

- Technical specification, deployment and rollback guide, roadmap and updated architecture and product overview (`d0711c7`).
- `dsh-fleet` CLI for profile installation, dry-run, `.bak-*` backup, uninstall, 8-check read-only diagnostics, and offline Ed25519 license management (`5fcd4f1`).
- `GET /plugin/fleet/doctor`, `GET/POST /plugin/fleet/license`, and in-plugin Doctor/License UI (`5fcd4f1`, `96ab976`). Ed25519-signed Pro/Team licenses expose organization and seat metadata; missing or expired licenses fall back to Community.
- Standalone `site/` showcase deployed via GitHub Pages (`.github/workflows/deploy-pages.yml`) and `scripts/release-check.mjs` package verification (`96ab976`, `df0ff54`, `6cd0960`).

### Changed

- Established v0.6 release budgets (`bin/ + server/ + client/ + shared/` at 7,800 LOC, 140,000 B client, 18,432 B CSS) on top of `5e61ddd` (measured at `df0ff54`: `125,872 B` client, `17,714 B` CSS, `6,964 LOC`).

## [0.5.0] - 2026-12-07

### Added

- Persistent runs with 1–6 lanes, linked worktrees, lane actions and enriched `herdr:runs` SSE updates. Added Git push, PR discovery/creation and commit–push–PR actions (`ca66315`).
- Parallel Mission Board, multi-lane launcher, inline approvals and PR controls in the diff drawer (`52f234f`).

### Fixed

- Aligned the merged HTTP/SSE contracts and size assertions. Cleanup removes the linked worktree before closing its pane. Broadcast handles shell panes. Refined lane footers and the launcher (`d89b171`, `5e61ddd`).

## [0.4.1] - 2026-12-07

### Added

- Git commit and file revert, live diff summaries, structured ACP tool audit text, push/pool telemetry, engine quick menu, toasts and diagnostics (`1b62cb5`, `287eade`).

### Fixed

- Aligned the commit result's `hash` field, corrected dark contrast and preserved diff statistics and inbox actions in tight layouts (`1666a1d`, `46d4d95`).

## [0.4.0] - 2026-12-07

### Changed

- Rebuilt the ACP adapter, warm process pool and mtime history index. Replaced local Herdr polling with v22 subscriptions and byte-offset tailing. Unified both tracks behind a multiplexed SSE channel, workbench and command palette (`3de025b`, `6836031`, `106ca9e`, `a57eea3`).
- Core source fell from 11,984 to 4,906 lines (−59.1%). Added bundle, CSS, VM loader and source hygiene gates (`a4e08be`, `677bc94`).

### Fixed

- Cached preset discovery and deferred binding writes on hot switch. Corrected context window metadata, cold AGY catalog warmup and the palette shortcut (`8913921`, `9102cb0`).

## [0.3.1] - 2026-12-05

### Added

- M4–M7 introduced AGY base model/effort selection, serializer checks, explicit fork and portable handoff, same-session ACP switching, bound transcripts, controlled terminal input and workspace/worktree management (`2c3256a`, `ec44902`, `004ec1d`, `0e18387`).

### Fixed

- Normalized Herdr v22 integration status, bounded the engine submenu, exposed the AGY picker by default and added Escape dismissal (`4750536`).

## [0.2.0] - 2026-12-05

### Added

- Clean-slate plugin and size/safety budgets, native ACP conversations with per-session selection, external history import, and a local/SSH Herdr workbench with ANSI screen and Git diff (`3d6f7ca`, `963ca68`, `8386d6c`).
- DSH resource integration, right-sidebar companion, header indicators and keyboard shortcuts for the two-track interface (`20bcb77`).
