# Changelog

Entries use Keep a Changelog categories and newest-first ordering. Dates below are the repository milestone dates. The v0.6 entry tracks the frozen release contract pending integrated package acceptance.

## [0.6.0] - Unreleased

### Added

- Technical specification, deployment and rollback guide, roadmap and updated architecture and product overview.
- A `dsh-fleet` executable for profile installation, dry-run, uninstall, diagnostics and offline license management. The CLI and release-check implementation landed on the distribution branch in `5fcd4f1`.
- Added `GET /plugin/fleet/doctor` and `GET/POST /plugin/fleet/license` in the same change. Ed25519-signed Pro/Team licenses expose organization and seat metadata. Missing or expired licenses fall back to Community.
- A standalone `site/` showcase uses 3082 product captures. Release checks cover the CLI, documents and built runtime in the npm package, with the site distributed separately.

### Changed

- The v0.6 release budget covers `bin/ + server/ + client/ + shared/` at 7,800 LOC, a 140,000 B client and an 18,432 B CSS ceiling. The integration base is `5e61ddd`. See the [release gates](docs/SPEC.md#verification-gate-matrix).

## [0.5.0] - 2026-12-07

### Added

- Persistent runs with 1–6 lanes, linked worktrees, lane actions and enriched `herdr:runs` SSE updates. Added Git push, PR discovery/creation and commit–push–PR actions. (`ca66315`)
- Parallel Mission Board, multi-lane launcher, inline approvals and PR controls in the diff drawer. (`52f234f`)

### Fixed

- Aligned the merged HTTP/SSE contracts and size assertions. Cleanup removes the linked worktree before closing its pane. Broadcast handles shell panes. Refined lane footers and the launcher. (`d89b171`, `5e61ddd`)

## [0.4.1] - 2026-12-07

### Added

- Git commit and file revert, live diff summaries, structured ACP tool audit text, push/pool telemetry, engine quick menu, toasts and diagnostics. (`1b62cb5`, `287eade`)

### Fixed

- Aligned the commit result's `hash` field, corrected dark contrast and preserved diff statistics and inbox actions in tight layouts. (`1666a1d`, `46d4d95`)

## [0.4.0] - 2026-12-07

### Changed

- Rebuilt the ACP adapter, warm process pool and mtime history index. Replaced local Herdr polling with v22 subscriptions and byte-offset tailing. Unified both tracks behind a multiplexed SSE channel, workbench and command palette. (`3de025b`, `6836031`, `106ca9e`, `a57eea3`)
- Core source fell from 11,984 to 4,906 lines (−59.1%). Added bundle, CSS, VM loader and source hygiene gates. (`a4e08be`, `677bc94`)

### Fixed

- Cached preset discovery and deferred binding writes on hot switch. Corrected context window metadata, cold AGY catalog warmup and the palette shortcut. (`8913921`, `9102cb0`)

## [0.3.1] - 2026-12-05

### Added

- M4–M7 introduced AGY base model/effort selection, serializer checks, explicit fork and portable handoff, same-session ACP switching, bound transcripts, controlled terminal input and workspace/worktree management. (`2c3256a`, `ec44902`, `004ec1d`, `0e18387`)

### Fixed

- Normalized Herdr v22 integration status, bounded the engine submenu, exposed the AGY picker by default and added Escape dismissal. (`4750536`)

## [0.2.0] - 2026-12-05

### Added

- Clean-slate plugin and size/safety budgets, native ACP conversations with per-session selection, external history import, and a local/SSH Herdr workbench with ANSI screen and Git diff. (`3d6f7ca`, `963ca68`, `8386d6c`)
- DSH resource integration, right-sidebar companion, header indicators and keyboard shortcuts for the two-track interface. (`20bcb77`)
