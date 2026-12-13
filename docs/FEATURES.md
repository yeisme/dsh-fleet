# dsh-fleet Feature Catalog · Verified v0.4 → v0.8

Every row is a shipped, test-backed capability. **Module** names the implementing source, **Route / Slot** the wire contract or DSH extension point, and **Test** the suite that proves it (all under `test/`, run with `bun run test`). Gates: `bun run build:client && bun run check && bun run test` — 100% pass required; `client.js ≤ 192,000 B`, `client/styles.css ≤ 24,576 B`, core LOC ≤ 9,800, zero `backdrop-filter` / native `<select>` / UI emoji / `dangerouslySetInnerHTML`.

Legend: ✔ verified on this branch · ⤳ verified in the named suite on `main` (`7e49249`/`c1fa64e`) and re-run unchanged here.

## ACP engine track (native conversations)

| # | Version | Feature | Module | Route / Slot | Test |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | v0.4 | Unified `AcpRuntime` with **4.9 ms optimistic in-place engine switch**, purpose-bound (per-session, never changes the global default) | `server/acp/adapter.js` | `POST /plugin/fleet/acp/sessions/:id/switch-engine` | `test/acp-unified.test.mjs` ⤳ |
| 2 | v0.4 | Warm stdio JSON-RPC process pool: one PID per preset, LRU + idle TTL, catalog-cache.json read < 1 ms | `server/acp/pool.js` | `POST /plugin/fleet/acp/pool/flush`, `GET /plugin/fleet/telemetry` | `test/acp-unified.test.mjs` ⤳ |
| 3 | v0.4 | AGY dual-layer catalog (`thought_level` per model) and strict `allow_once` permission preference | `server/acp/pool.js` | — | `test/acp-unified.test.mjs` ⤳ |
| 4 | v0.4 | `AcpClient` isolates `session/load` replays; cached preset discovery; `dsh` adapter excluded | `server/acp/client.js`, `server/acp/discovery.js` | `GET /plugin/fleet/acp/presets`, `POST /plugin/fleet/acp/presets/:id/probe` | `test/acp-unified.test.mjs` ⤳ |
| 5 | v0.4 | mtime-indexed external history: 100-item AGY query in 3.79 ms cold / 1.51 ms warm, incremental re-parse | `server/acp/history.js` | `GET /plugin/fleet/acp/history`, `GET /plugin/fleet/acp/history/preview` | `test/history-handoff.test.mjs` ⤳ |
| 6 | v0.4 | Real AGY transcript decoder (USER_INPUT / PLANNER_RESPONSE, no GENERIC misattribution) — now shared, zero ACP imports | `shared/transcript-decoder.js` | — | `test/history-handoff.test.mjs` ⤳ |
| 7 | v0.5 | Portable `dsh-fleet-chat.v1` JSON + Markdown round-trip with coverage, 12 KiB handoff digest, `live=1` session list merge | `server/acp/handoff.js`, `server/acp/history.js` | `POST /plugin/fleet/acp/history/import`, `POST /plugin/fleet/acp/history/upload` | `test/history-handoff.test.mjs` ⤳ |
| 8 | v0.5 | Explicit session fork with context, native session creation (spawn / fork / upload / herdr) and legacy `fleet-acp-*` compat shim | `server/acp/adapter.js` | `POST /plugin/fleet/acp/fork`, `POST /plugin/fleet/acp/sessions` | `test/acp-unified.test.mjs` ⤳ |
| 9 | v0.5 | Delta handoff reconciliation (`unknown → confirm/resend`), thread reset, send-to-local-AGY receipts | `server/acp/handoff.js` | `POST /plugin/fleet/acp/sessions/:id/handoff`, `POST /plugin/fleet/acp/sessions/:id/reset-thread`, `POST /plugin/fleet/acp/sessions/:id/send-agy`, `GET /plugin/fleet/operations/:id` | `test/acp-unified.test.mjs`, `test/server-hygiene.test.mjs` ⤳ |
| 10 | v0.7 | ACP architecture hygiene: `server/acp` ≤ 2,200 LOC, legacy bridge/llm-adapter deleted, `shell: false` everywhere | `server/acp/*` | — | `test/acp-unified.test.mjs` ⤳ |
| 11 | v0.4 | Structured ACP tool-audit text, engine quick menu, per-session model/mode bridge and header ACP badge | `client/engine-bar.jsx` | `conversation.input.model.options`, `conversation.session.header.actions`, `conversation.input.dock`, `sidebar.session.row.leading` | `test/server-hygiene.test.mjs` (VM apply) ⤳ |
| 12 | v0.7.1 | Bilingual EN/ZH dictionary (335 keys, identical placeholders), auto-detection and zero-reload switching | `client/i18n.js` | `⌘K → Settings` | `test/v071-i18n-receipt.test.mjs` ⤳ |

## Herdr workbench, parallel runs and Git (external agents)

| # | Version | Feature | Module | Route / Slot | Test |
| --- | --- | --- | --- | --- | --- |
| 13 | v0.4 | Herdr v22 `events.subscribe` push with 30 ms burst coalescing (< 100 ms), strict `pane_id` subscriptions | `server/herdr/hub.js`, `server/herdr/transport.js` | `GET /plugin/fleet/stream` (`herdr:state`, `herdr:frame`) | `test/herdr-push.test.mjs` ⤳ |
| 14 | v0.4 | `TranscriptTailer` reads only delta bytes, resets on truncation, `realpathSync`-confined, never guesses cwd+mtime | `server/herdr/tailer.js` | — | `test/herdr-push.test.mjs` ⤳ |
| 15 | v0.4 | Single multiplexed SSE per tab with watch leases; `activeViewports` returns to 0 on disconnect; client isolation | `server/index.js`, `client/sdk.js` | `GET /plugin/fleet/stream?clientId=`, `POST /plugin/fleet/watch` | `test/server-hygiene.test.mjs` ⤳ |
| 16 | v0.5 | Disabled SSH host never falls back to the local socket across snapshot / read / act / diff / manage | `server/herdr/transport.js` | `GET /plugin/fleet/herdr/state` | `test/herdr-push.test.mjs` ⤳ |
| 17 | v0.4.1 | `writePolicy` scoping, `expectRevision` 409 rollback, dual rate-limit buckets, `close-pane` confirmed, `integration.list`, `git diff --cached` | `server/herdr/transport.js` | `POST /plugin/fleet/herdr/act`, `POST /plugin/fleet/herdr/manage`, `GET /plugin/fleet/herdr/integrations` | `test/herdr-push.test.mjs` ⤳ |
| 18 | v0.4.1 | Git commit / revert-file guards, path-traversal rejection, diffSummary cache, telemetry | `server/herdr/transport.js` | `GET /plugin/fleet/herdr/diff`, `POST /plugin/fleet/herdr/git`, `GET /plugin/fleet/telemetry` | `test/herdr-push.test.mjs` ⤳ |
| 19 | v0.5 | Persistent 1–6 lane runs with linked worktrees, partial receipts, atomic persistence, enriched `herdr:runs`, broadcast/interrupt | `server/herdr/runs.js` | `GET/POST /plugin/fleet/herdr/runs`, `POST /plugin/fleet/herdr/runs/:id/action`, `DELETE /plugin/fleet/herdr/runs/:id` | `test/herdr-runs-pr.test.mjs` ⤳ |
| 20 | v0.5 | `gitAction` push / create-pr / commit-push-pr: confirmation guards, detached-HEAD handling, PR reuse, 30 s cache, zero shell injection | `server/herdr/transport.js` | `POST /plugin/fleet/herdr/git` | `test/herdr-runs-pr.test.mjs` ⤳ |
| 21 | v0.5 | Worktree-first safe cleanup (remove before close-pane, main-repo and `.git`-dir guards), inline approvals and PR controls | `server/herdr/runs.js`, `client/runs-view.jsx`, `client/inspector.jsx` | `POST /plugin/fleet/herdr/runs/:id/action { cleanup }` | `test/herdr-runs-pr.test.mjs` ⤳ |
| 22 | v0.7 | `.worktreeinclude` safe sync: pattern rejection, `realpathSync` containment, 64 files / 10 MiB / 32 MiB caps | `server/herdr/worktree-env.js` | `POST /plugin/fleet/herdr/runs` (`isolation.syncWorktreeInclude`) | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 23 | v0.7 | macOS APFS Copy-on-Write (`@cow:` via `cp -cR`, `shell: false`), deterministic lane ports + `.dsh-fleet.lane.env` (`0600` + `info/exclude`) | `server/herdr/worktree-env.js` | `POST /plugin/fleet/herdr/runs` (`isolation.portBase`, `apfsCow`) | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 24 | v0.7 | SHA-256 trusted `.dsh-fleet.json` hooks (`confirmed: true` + `trustHookHash`, strict argv, 60 s / 30 s timeouts) | `server/herdr/worktree-env.js`, `server/config.js` | `PUT /plugin/fleet/config` (`trustedRepoHooks`) | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 25 | v0.7 | 15 s **File-Lease Collision Radar** over the existing `herdr:runs` event (zero extra polling, shared-cwd de-duplication) | `server/herdr/runs.js`, `server/herdr/transport.js` | `herdr:runs` · `collisions[]` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 26 | v0.7 | **Best-of-N Arena** (`mode: "arena"`, shared `taskPrompt`, per-lane scorecards) and batch `verifyRun` (`shell: false`, concurrency 3, 409/429, `confirmed: true`) | `server/herdr/runs.js` | `POST /plugin/fleet/herdr/runs/:id/verify` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 27 | v0.7 | `adopt-winner` with optional `closeLoserPanes` / `removeLoserWorktrees`, teardown hooks, discarded-loser bookkeeping | `server/herdr/runs.js` | `POST /plugin/fleet/herdr/runs/:id/action { adopt-winner }` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 28 | v0.7 | Per-turn Git checkpoints on a temp `GIT_INDEX_FILE` (zero mutation of `.git/index`, refs, stash), auto `pre-prompt` capture, 5 s / 500-file / 50 MiB circuit-breaker | `server/herdr/checkpoints.js` | `GET /plugin/fleet/herdr/checkpoints`, `POST /plugin/fleet/herdr/checkpoints/capture` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 29 | v0.7 | Safe rewind: 40-hex `treeOid` + canonical cwd checks, mandatory `pre-rewind` safety snapshot, temp-index restore, extra-file cleanup confined to `topReal` | `server/herdr/checkpoints.js` | `POST /plugin/fleet/herdr/checkpoints/rewind` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 30 | v0.7 | **Read-only cross-model Judge** in an isolated `::ro::` ACP pool (`writeTextFile: false`, every permission rejected, 64 KiB diff, 90 s timeout, JSON / non-JSON degrade, 408/409/429) | `server/herdr/judge.js` | `GET/POST /plugin/fleet/herdr/judge` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 31 | v0.7 | Whitelisted **Open in IDE** (`cursor`/`code`/`zed`, `shell: false`, server-resolved cwd only, 2 req/s) | `server/herdr/transport.js` | `POST /plugin/fleet/herdr/open-ide` | `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 32 | v0.7 | Strict `server/herdr/*` invariant: zero imports from `server/acp/*`, zero DSH store writes, ≤ 2,800 LOC | `server/herdr/*` | — | `test/herdr-push.test.mjs`, `test/server-hygiene.test.mjs` ⤳ |
| 33 | v0.7 | Zero-dependency React syntax tokenizer + `Unified | Split` diff, line-level inline comments dispatched to the lane, zero `dangerouslySetInnerHTML` | `client/diff-highlight.js`, `client/inspector.jsx` | `POST /plugin/fleet/herdr/act` | `test/server-hygiene.test.mjs`, `test/v07-isolation-judge-rewind.test.mjs` ⤳ |
| 34 | v0.4 | Shared attention model (classify / sort / counts / roster grouping) and `parseApprovalOptions` | `shared/attention.js`, `shared/approval-options.js` | — | `test/herdr-push.test.mjs` ⤳ |
| 35 | v0.7.1 | Obsidian Dark **Run Receipt Card**: deterministic 840×440 SVG + PNG export with strict redaction (zero paths, URLs, secrets, prompts, code) | `client/receipt-card.jsx` | — | `test/v071-i18n-receipt.test.mjs` ⤳ |

## Service, distribution and operations

| # | Version | Feature | Module | Route / Slot | Test |
| --- | --- | --- | --- | --- | --- |
| 36 | v0.4 | 403 auth on every route (incl. health/doctor/license/SSE), 64 KiB JSON cap (413), 400 on malformed JSON, `Cache-Control: no-store` | `server/index.js` | all `/plugin/fleet/*` | `test/server-hygiene.test.mjs` ⤳ |
| 37 | v0.4 | `/fleet-import`, `/fleet-handoff`, `/fleet-engine` slash commands; `⌘K`/`Ctrl+K` palette with capture-phase fallback; context-menu entries | `client/main.js`, `client/palette.jsx` | `command/executed`, shortcuts, `contextMenus`, `shell.overlay` | `test/server-hygiene.test.mjs` (VM apply) ⤳ |
| 38 | v0.6 | `dsh-fleet` CLI: `install --dry-run`, `.bak-*` backup, `--uninstall`, unrelated settings untouched | `bin/dsh-fleet.mjs` | — | `test/cli-doctor-license.test.mjs` ⤳ |
| 39 | v0.6 | 8-check read-only `doctor` (`node`, `dsh-home`, `bundle`, `herdr-daemon`, `herdr-hooks`, `acp-engines`, `git-gh`, `license`), fail vs warn, corrupt-cache tolerance | `server/doctor.js` | `GET /plugin/fleet/doctor`, `dsh-fleet doctor --json` | `test/cli-doctor-license.test.mjs`, `test/server-hygiene.test.mjs` ⤳ |
| 40 | v0.6 | Offline Ed25519 `DSHF1` licenses: keygen/signer, tamper + expiry rejection, owner-only store, env-over-disk, masked keys, Community fallback | `server/license.js`, `bin/dsh-fleet.mjs` | `GET/POST /plugin/fleet/license` | `test/cli-doctor-license.test.mjs`, `test/server-hygiene.test.mjs` ⤳ |
| 41 | v0.4 | Config & binding stores isolate `DSH_HOME` (`<home>/fleet-v2`), write atomically, fail closed with backup on corruption | `server/config.js` | `GET/PUT /plugin/fleet/config` | `test/server-hygiene.test.mjs` ⤳ |
| 42 | v0.4 | Deterministic bundler: classic DSH module loader, seed-only `require`, production JSX, byte-identical rebuild check | `scripts/build.mjs` | — | `test/server-hygiene.test.mjs` ⤳ |
| 43 | v0.6 | Standalone `site/` showcase + GitHub Pages CI; `release:check` package verification (README.zh-CN included, `.github/` excluded) | `site/app.js`, `.github/workflows/deploy-pages.yml`, `scripts/release-check.mjs` | — | `bun run release:check` ⤳ |
| 44 | v0.7.1 | Tag-driven GitHub Release CI (tag/version alignment, full gate run, `.tgz` + `SHA256SUMS.txt`, optional npm publish) | `.github/workflows/release.yml` | — | CI on `v*.*.*` ⤳ |
| 45 | v0.7 | English `README.md` + complete `README.zh-CN.md` shipped in the tarball | `README.md`, `README.zh-CN.md` | — | `scripts/release-check.mjs` ⤳ |

## v0.8 · Open-source DSH UI kit, DSH-native visual overhaul (Lane 1, this branch)

| # | Version | Feature | Module | Route / Slot | Test |
| --- | --- | --- | --- | --- | --- |
| 46 | v0.8 | Pure formatter suite: `shortBranch`, `shortCwd` (strips homes, `user@host:`, `~/.herdr/worktrees`), `fmtDuration`, `fmtRelative` (zh/en), `fmtDiffStat` | `client/kit/format.js` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 47 | v0.8 | `attentionRank` / `attentionState` (`approval 0 · error 1 · running 2 · unread-done 3 · idle 4 · offline 5`) and non-mutating `sortAgentsByAttention` | `client/kit/format.js` | right sidebar tab, console rows | `test/v08-kit-redesign.test.mjs` ✔ |
| 48 | v0.8 | `redactText` + `buildAgentContextDigest`: ≤ 2,400-char redacted markdown for "Send Digest to Chat" (tokens, JWTs, PEM, `Bearer`, `key=value`, URL credentials, SSH prefixes, home paths all stripped) | `client/kit/format.js` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 49 | v0.8 | DSH-native primitives `StatusDot`, `QuietMeta`, `SegSwitch`, `ActionMenu`, `ConfirmAction` (4 s two-step), `SlideDrawer`, `EmptyHint`, `ShortcutSheet` (`?` sheet) — React-only, MIT | `client/kit/primitives.jsx` | `sidebar.right.pane.tab`, `shell.overlay` | `test/v08-kit-redesign.test.mjs` ✔ |
| 50 | v0.8 | Optional WebAudio cues (`approval` / `done` / `error`), muted by default, lazy context, safe no-op in node | `client/kit/audio.js` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 51 | v0.8 | `--dsw-alias-*` token inheritance (`bg-base`, `bg-module-platform`, `interactive-bg-hover`, `border-l1…l4`, `label-primary/caption/dimmed`, `dsh-font-family-*`) with Light + Obsidian Dark (`body[data-ds-dark-theme]`) fallbacks and `color-mix()` state tints | `client/styles.css` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 52 | v0.8 | Anti-text-wall restyle: quiet ghost buttons, neutral active states, hairline cards without colored left stripes or double rings, 1 `·`-separated meta line instead of pill soup; accent reserved for the single primary CTA and focus rings | `client/styles.css` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 53 | v0.8 | Styles for the v0.8 native slots: Runtime Composer Chip `.f-rt-chip`, Right Sidebar Herdr Tab `.f-rtab*`, Full-Width Linear Console `.f-con*`, SlideDrawer `.f-sdraw*`, QuietMeta `.f-qmeta`, SegSwitch `.f-seg*`, ShortcutSheet `.f-ksh*` | `client/styles.css` | `conversation.input.left`, `conversation.hero.options`, `sidebar.panellist`/`main`, `sidebarRightTabs` | `test/v08-kit-redesign.test.mjs` ✔ |
| 54 | v0.8 | Every class used by palette / inspector / runs view / engine bar / receipt card preserved; workbench-exclusive rail & composer styles retired in lockstep with the `workbench.jsx` deletion planned for Lane 2 | `client/styles.css` | — | `test/v08-kit-redesign.test.mjs` ✔ |
| 55 | v0.8 | Kit & stylesheet hygiene gates: zero emoji / native select / raw HTML / blur filters / raw fetch in `client/kit/*`; CSS ≤ 24,576 B and `client.js` ≤ 192,000 B (CSS is inlined into the bundle) | `client/kit/*`, `client/styles.css`, `scripts/build.mjs` | — | `test/v08-kit-redesign.test.mjs`, `test/server-hygiene.test.mjs` ✔ |
| 56 | v0.8 | Open-source kit reference and this verified catalog | `docs/COMPONENTS.md`, `docs/FEATURES.md` | — | `test/v08-kit-redesign.test.mjs` ✔ |

### Contracted for v0.8 Lane 2 (`v08-pi-native-ui`, not on this branch)

These entries are specified by the frozen v0.8 contract and will be verified by `test/v08-native-slots.test.mjs` once Lane 2 lands on top of this branch: `HerdrMonitorConsole` in `sidebar.panellist`/`main` (full-width, zero second sidebar), `HerdrRightTab` via `ctx.sidebarRightTabs.register({ id: 'dsh-fleet.herdr' })` with graceful fallback, Runtime Chip in `conversation.input.left` (`dsh-fleet-runtime-chip`, order 20) and `conversation.hero.options` (`dsh-fleet-hero-runtime`), quiet `Herdr · N` toggle in `conversation.session.header.utilities` (`dsh-fleet-herdr-toggle`, order -6), quiet ACP badge only when non-native/readonly/error, inspector `Live` tab, and the deletion of `client/workbench.jsx`.
