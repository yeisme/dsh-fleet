# dsh-fleet v0.7.1 specification

This specification defines the DSH plugin, its browser client, its v0.7 parallel worktree isolation / Arena / Judge / Checkpoint contracts, and its offline distribution interface. The merged v0.7.0 runtime baseline is Git revision `7e49249`; v0.7.1 adds bilingual EN/ZH UI switching, the redacted shareable Run Receipt Card, global English/Chinese documentation, and Tag-driven GitHub Release automation. Historical measurements and module ownership are documented in [Architecture](ARCHITECTURE.md).

## Product scope and invariants

| Boundary | Required behavior |
| --- | --- |
| Native conversations | DSH owns the session, its active agent and model selection. A user can switch an eligible conversation in place, import history or fork with explicit context. Fleet does not change the user's global default when switching. |
| External agents | Herdr owns panes, workspaces and worktrees. Observing, prompting, verifying, judging, checkpointing and orchestrating external agents must produce **zero writes to DSH session or workspace stores**. Only an explicit `POST /acp/import-herdr` creates a DSH conversation from a viewport. |
| Module isolation | `server/herdr/*.js` must contain **strictly zero imports** from `server/acp/*`. Pure read-only transcript decoding lives in `shared/transcript-decoder.js`. Cross-track dependencies (such as the read-only ACP pool for `JudgeService`) are injected exclusively by `server/index.js`. |
| Local execution | Launch ACP adapters, Git, `gh`, SSH, `cp -cR`, whitelisted IDEs (`cursor`, `code`, `zed`), Arena verify commands and trusted repo hooks with explicit argv arrays and `shell: false`. An intentional prompt to a shell pane executes in that pane. |
| Data ownership | Resolve `dataDir` to `<DSH_HOME>/fleet-v2`. The default home is `~/.dsh`. A profile manifest lives separately under `<DSH_HOME>/profiles/<profile>/`. Engine transcripts, Git objects and Herdr state belong to their respective tools. |
| Environment | Live release checks use `127.0.0.1:3082` and `~/.dsh-test`. Production `3081` and `~/.dsh` are outside that procedure. Selecting a port alone does not isolate storage. |
| Non-goals | Fleet supplies pane snapshots, Diff/Judge/Rewind drawers and explicit input. Full terminal attachment belongs to Herdr. Core workflows are MIT-licensed with no paywall; optional offline `DSHF1` commercial tokens carry signed organization and seat metadata without a hosted license service. |

## HTTP conventions

All routes below use the prefix `/plugin/fleet`. The DSH connection guard runs before request dispatch, including health, doctor, license and SSE. On rejection it returns HTTP 403 with `{"ok":false,"reason":"forbidden"}`. The SDK uses same-origin credentials. JSON responses use UTF-8 and `Cache-Control: no-store`. The ordinary JSON request limit is 64 KiB. Malformed JSON returns 400 and oversized bodies take the 413 path. The history upload endpoint has a larger envelope (`2 MiB + 64 KiB`).

Tables list JSON keys. A trailing `?` denotes an optional request key. A successful JSON response includes `ok: true` unless indicated otherwise. Route parameters are URL-encoded. Unknown routes and missing receipts return 404. Error responses follow `{ "ok": false, "code"?: string, "error": string, "currentRevision"?: number }`. Clients must also inspect operation and per-lane outcomes inside successful HTTP responses.

### Multiplexed SSE and watch leases

Open **one** `GET /plugin/fleet/stream?clientId=<id>` per client instance. Generate a stable, distinct ID for each tab and reuse it across reconnects. Omitting it makes the server generate an ID. The response uses `text/event-stream`, named events with one JSON `data` record, blank-line framing and a `: ping` comment every 20 s.

| Event | JSON data | Delivery |
| --- | --- | --- |
| `acp:snapshot` | `{presets, bindings}` | Initial snapshot and refreshed preset catalog. |
| `acp:binding` | The binding object itself, keyed by `sessionId` | Session change, broadcast to connected clients. |
| `herdr:state` | `{machines, workspaces, agents, discoveredMachines, updatedAt, localOnline, error, writePolicy}` | Initial state when available, then fleet updates. |
| `herdr:runs` | `{runs}` | Enriched run list (including `collisions[]`, `summary.collisions`, per-lane `laneEnv`, `verify`, `judge`, `scorecard`) on connection, run/verify/judge/rewind mutations, and 15 s collision scans when signatures change. |
| `herdr:frame` | `{ok, uid, found, agent, screen, revision, screenRevision, truncated, turns, transcriptBound, approval, options, diffSummary, ts}` on success | Only clients watching that UID. `diffSummary` preserves exact shape `{branch, changedCount, added, removed}` (or `null`). A missing pane yields `ok: false`, `found: false` and an error. |

1. Open the stream, then `POST /watch` with `{"clientId":"tab-a","uid":"local:p1"}`, substituting a UID from state. The reply is `{ok, uid, frame, activeLeases}`. A blank client ID returns 400.
2. A second watch replaces that client's UID. The server can send the initial frame over SSE as well as returning it over HTTP. Check the frame UID before rendering. Clients on the same UID share the underlying watcher.
3. Send `{"clientId":"tab-a","uid":null}` to release. Closing the stream also releases its lease. A replacement stream with the same client ID ends the previous stream and clears its watch. The last client on a UID releases the transcript watcher.
4. On reconnect, use fresh snapshots and re-post the desired UID. The SDK backs off from 1.5 s to 6 s. The protocol provides no durable event cursor. Health's `activeViewports` counts client leases, which can exceed the number of watched files.

### Service, diagnostics and configuration

| Method and path | Input | Response |
| --- | --- | --- |
| `GET /health` | — | `ok, version, uptimeSec, dataDir, activeViewports` |
| `GET /config` | — | `config, discoveredMachines` |
| `PUT /config` | Partial top-level config object | `config, presets`. Refreshes adapter routes and Herdr state. Arrays replace their previous value. |
| `GET /telemetry` | — | `acp.{pool,history,activeBindings}`, `herdr.{pushConnected,eventCount,activeWatchers,activeLeases,remoteEnabledCount,activeRuns}` |
| `GET /doctor` | — | HTTP 200 with the 8-check diagnostic report below |
| `GET /license` | — | HTTP 200 with normalized license view |
| `POST /license` | `{key}` or `{"action":"clear"}` | License view on success, HTTP 400 `invalid_license` for an invalid activation |
| `GET /stream`, `POST /watch` | Client ID and optional viewport UID | SSE stream and watch response described above |

Config schema version 2 (`<dataDir>/config.json`) accepts:
- `writePolicy`: `'read-only' | 'dsh-only' | 'all'` (default `'dsh-only'`)
- `experimentalInPlaceSwitch`: boolean (default `true`)
- `customAcp[]`: `[{ id, label, command, args, env? }]`
- `sshHosts[]`: `[{ id, label, host, user?, port?, herdrBin?, enabled }]`
- `trustedRepoHooks`: `{ [repoRealPath]: sha256Hex }` (up to 200 entries, 64-char lowercase SHA-256 hex digests for `.dsh-fleet.json` hooks)

### ACP and portable conversations

| Method and path | Input | Response or effect |
| --- | --- | --- |
| `GET /acp/presets` | — | `presets` with installation, capabilities and cache/warm state |
| `POST /acp/presets/:id/probe` | — | `result, presets` from the adapter handshake |
| `GET /acp/bindings` | — | `bindings` for native and legacy sessions |
| `POST /acp/sessions` | `presetId, workspaceId?, cwd?, title?, initialPrompt?` | `binding`. An initial prompt requests a follow-up. |
| `POST /acp/sessions/:id/switch-engine` | `targetEngine, modelId?, reasoningEffort?` | `binding`. Use installed preset ID or `dsh-native` to restore. |
| `POST /acp/sessions/:id/model` | `modelId, reasoningEffort?` | `binding` |
| `POST /acp/sessions/:id/mode` | `modeId` | `binding` |
| `POST /acp/sessions/:id/handoff` | `action` = `confirm` or `resend` (`retry` alias) | Reconciled `binding`. Resend arms the next turn. |
| `POST /acp/sessions/:id/reset-thread` | — | `binding` with external thread references and pending context cleared. The DSH conversation keeps its ID. |
| `GET /acp/sessions/:id/export` | — | `sessionId, title, cwd, engineLabel, bundle, markdown, handoff` |
| `POST /acp/sessions/:id/send-agy` | `cwd?, taskPrompt?` (alias `task`), `submitNow?` | `receipt`. Default creates an empty local AGY conversation. Explicit submission executes a prompt. |
| `GET /operations/:id` | Operation ID from a receipt | `receipt`. Process-local history holds up to 200 receipts. |
| `GET /acp/history` | Query `cwd?, engine?, q?, live?` | `items`. Only `live=1` requests the ACP list in addition to indexed records. |
| `GET /acp/history/preview` | Query `key` from an item | `item, turns, totalTurns, truncated` |
| `POST /acp/history/import` | `key, mode?, workspaceId?, cwd?` | `binding`. Modes are `continue` (default) and `readonly`. |
| `POST /acp/history/upload` | `filename, content, mode?, presetId?, workspaceId?, cwd?` | `binding, coverage`. JSON string content, up to 2 MiB UTF-8, within a `2 MiB + 64 KiB` JSON envelope. |
| `POST /acp/fork` | `sourceSessionId, targetPresetId?, workspaceId?, cwd?, title?` | `binding, receipt` for the new child conversation |
| `POST /acp/import-herdr` | `uid, presetId?, workspaceId?, cwd?` | `binding` seeded from the observed turns or screen excerpt |
| `POST /acp/pool/flush` | — | `flushed, pool`. Releases idle processes and publishes a snapshot. |

Portable JSON uses `schema: "dsh-fleet-chat.v1"`, `schemaVersion: 1`, `exportedAt`, `source`, `title`, `cwdHint`, `coverage` and `turns`. Handoff carries `text, byteLength, digestHash, omittedTurns, missingAttachments, turnCount` with a 12 KiB summary budget. Preserve coverage information when moving between engines. Markdown, text and supported JSONL transcripts are also accepted.

### Herdr workbench, Git, isolation, Arena, Judge and Checkpoints

| Method and path | Input | Response or effect |
| --- | --- | --- |
| `GET /herdr/state` | Query `discover=1` to refresh machine discovery | `ok` plus the same fields as the state event |
| `POST /herdr/act` | `uid, kind, text?, keys?, expectRevision?, skipCheckpoint?` | `ok`; kinds are `prompt`, `answer`, `text`, `keys`. Key arrays contain 1–16 validated chords. Local `prompt` triggers best-effort `pre-prompt` checkpoint unless `skipCheckpoint: true`. |
| `GET /herdr/diff` | Query `uid, file?` | `cwd, branch, files, patch, truncated, stagedOnly, clean, pr` on success. Request a relative file for its patch. |
| `POST /herdr/git` | `uid, action` and action-specific fields below | `result, diff` after execution and cache invalidation |
| `GET /herdr/integrations` | — | `integrations` on the local Herdr host |
| `POST /herdr/integrations/install` | `id` | Installation result plus refreshed `integrations` |
| `POST /herdr/manage` | `action` and creation or pane fields | `operationId` and action result. A partially completed create may return HTTP 207, `ok: false`, `steps` and an existing pane ID. |
| `GET /herdr/runs` | — | `runs`, with lane state, isolation metadata, collisions, cached approvals/diffs/PRs, verify results, latest judge summary and scorecards |
| `POST /herdr/runs` | `title, repoCwd?, baseRef?, machineId?, createWorktrees?, mode?, taskPrompt?, verifyArgv?, isolation?, confirmed?, lanes` | `run`. Supports `'parallel'` and `'arena'` modes plus worktree isolation provisioning. Check every lane's launch outcome. |
| `POST /herdr/runs/:id/verify` | `argv?, laneIds?, timeoutMs?, confirmed: true` | `run, results[]` (`laneId, uid, status, exitCode, durationMs, outputTail`). Runs shell-free argv verification across local lanes. |
| `POST /herdr/runs/:id/action` | `action` and action-specific fields (`broadcast`, `interrupt`, `archive`, `unarchive`, `adopt-winner`, `cleanup`) | Updated `run, results[]` (plus `winnerLaneId` on `adopt-winner`). |
| `DELETE /herdr/runs/:id` | — | `ok, id`. Forgets run metadata. Panes and worktrees have a separate cleanup action. |
| `GET /herdr/checkpoints` | Query `uid` | `ok, uid, checkpoints[]` (read-only allowed; `400 missing_uid`). |
| `POST /herdr/checkpoints/capture` | `uid, label?, trigger?` (`'manual' \| 'pre-prompt'`) | `ok, skipped, reason, deduplicated, checkpoint, checkpoints[]`. |
| `POST /herdr/checkpoints/rewind` | `uid, checkpointId, confirmed: true` | `ok, rewoundTo, safetyCheckpoint, removedFiles[], diff, checkpoints[]`. Mandatory `pre-rewind` safety snapshot before restore. |
| `GET /herdr/judge` | Query `uid` | `ok, uid, latest, reviews[]` (read-only allowed; `400 missing_uid`). |
| `POST /herdr/judge` | `uid, runId?, laneId?, judgePresetId?, includeVerify?` | `ok, review` from a hard read-only cross-model ACP session (`::ro::` pool). |
| `POST /herdr/open-ide` | `uid, ide` (`'cursor' \| 'code' \| 'zed'`) | `ok, ide, cwd`. Server resolves `cwd` from local Herdr agent; raw client paths are never accepted. |

**Git.** `commit` requires `message` (1–4,096 UTF-8 bytes after trimming), stages **all** changes in the checkout, and returns `result.hash`. Review the whole worktree first. `revert-file` takes `file` within the repository. `push` sets upstream to `origin` for `HEAD`. `create-pr` pushes first and reuses an existing PR if found. `commit-push-pr` optionally commits dirty changes when a message is supplied, then runs that same push/PR sequence. PR fields are `title?, body?, base?, draft?`. All four actions other than plain commit require `confirmed: true`. A later failure can leave a successful commit or push in place.

**Manage.** For `rename`, `focus`, `close-pane` and `split-spawn`, pass a pane `uid`, with `name` for rename and `confirmed: true` for close. `create` (alias `create-agent`) accepts `machineId?, kind?, name?, cwd?, initialPrompt?, createWorktree?, branch?, baseRef?`. A new worktree needs a repository and branch. Supported kinds are `agy`, `claude`, `codex`, `pi`, `opencode`, `cursor`, `shell`. Shell creation returns the pane directly. Integration install IDs are `antigravity-cli`, `claude`, `codex`, `opencode`, `pi`, `cursor`.

**Runs, Arena & Adopt Winner.** Supply 1–6 lanes with `name?, kind?, branch?, prompt?`. Worktree creation defaults on and requires `repoCwd`. Defaults are `machineId: "local"`, `baseRef: "HEAD"`, `mode: "parallel"`.
- **Arena mode (`mode: "arena"`)**: requires `lanes.length >= 2` (`400 invalid_lanes`) and `createWorktrees !== false` (`400 arena_requires_worktrees`). Any lane with an empty `prompt` inherits `taskPrompt`. Optional `verifyArgv` accepts `string[]` (1–24 non-empty strings with zero `\0`; raw strings rejected with `400 invalid_verify_argv`).
- **Isolation options (`isolation`)**: `{ syncWorktreeInclude?: boolean (default true), portIsolation?: boolean (default true), portBase?: number (int 1024..60000, default 3100), apfsCow?: boolean, runHooks?: boolean (default false), trustHookHash?: string }`. When trusting a new `.dsh-fleet.json` hash, `confirmed: true` is required.
- **Enriched run & lane fields**: Every enriched run carries `mode`, `taskPrompt`, `verifyArgv`, `isolation`, `winnerLaneId`, `hookNotice`, `collisions[]`, and `summary.collisions`. Every enriched lane carries `laneIndex` (`1..6`), `laneEnv`, `worktreeSetup`, `verify`, `judge` (latest cached review summary or `null`), and `scorecard`:
  `{ verifyStatus: 'idle'|'running'|'pass'|'fail'|'timeout'|'error', verifyDurationMs, exitCode, filesChanged, insertions, deletions, judgeVerdict, judgeSummary, criticalCount, warningCount }`.
- **Batch verification (`POST /herdr/runs/:id/verify`)**: requires Auth, `assertWritable`, and `confirmed: true` (`400 confirmation_required`). Local machine only (`400 remote_verify_unsupported`), 1 in-flight per `runId` (`409 verify_in_progress`), 1 req / 3 s per `runId` (`429 rate_limited`). `timeoutMs` is clamped to `[5_000, 120_000]` (default `60_000`). Runs `execFile(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...laneEnv, CI: '1' }, shell: false, timeout, killSignal: 'SIGKILL', maxBuffer: 512 * 1024 })` with bounded concurrency `3` and `outputTail` capped at `8,192 B`. Persists `lane.verify` and pushes `herdr:runs`.
- **Run actions**: `broadcast` sends `text` to present non-discarded lanes (including shell panes). `interrupt` sends `ctrl+c` to running non-discarded lanes. `archive` and `unarchive` update metadata only.
- **`adopt-winner`**: requires `confirmed: true` (`400 confirmation_required`) and `winnerLaneId` (`404 lane_not_found`). Optional `closeLoserPanes` (default `true`) and `removeLoserWorktrees` (default `true`). Sets `run.winnerLaneId`, keeps the winner lane intact, runs optional trusted `teardownArgv` and safe worktree-first cleanup on all non-discarded losing lanes, marks losers `state: 'discarded'`, leaves `run.archived = false`, persists and pushes `herdr:runs`.
- **`cleanup`**: requires `confirmed: true`, defaults to `closePanes: true, removeWorktrees: false`, skips already-discarded lanes, handles `workspace_not_found` cleanly, and archives the run even if a lane fails. When removal is requested, cleanup compares the checkout path with the main repo, guards against a directory-valued `.git`, and issues `worktree.remove` with `force: true` **before** `close-pane`, once per workspace.

**Checkpoints & Rewind.**
- `GET /herdr/checkpoints?uid=<uid>` returns stored checkpoints (Auth only, read-only permitted; `400 missing_uid`).
- `POST /herdr/checkpoints/capture` requires Auth + `assertWritable`, 1 req/s/uid (`429 rate_limited`). Rejects remote agents (`400 remote_checkpoints_unsupported`), missing cwd (`400 missing_cwd`), and unknown agents (`404 agent_not_found`). Returns `{ ok: true, skipped, reason, deduplicated, checkpoint, checkpoints }`.
- `POST /herdr/checkpoints/rewind` requires Auth + `assertWritable` + `confirmed: true` (`400 confirmation_required`), 1 req/s/uid (`429 rate_limited`). Validates `checkpointId` (`400 missing_checkpoint_id` / `404 checkpoint_not_found`), 40-hex `treeOid` (`400 invalid_checkpoint`), canonical `cwd` match (`409 cwd_mismatch`), and tree object existence via `git cat-file -t` (`410 checkpoint_gc_missing`). Before touching working-tree files, captures a mandatory automatic `pre-rewind` safety checkpoint (`409 pre_rewind_snapshot_failed` if skipped/failed). Restores via temp `GIT_INDEX_FILE` (`git read-tree <treeOid>` + `git checkout-index -a -f`), deletes non-ignored extra files outside the target tree (strictly confined inside `topReal`, never touching `.git` or `.dsh-fleet.lane.env`), runs `git reset --mixed --quiet HEAD`, invalidates Git cache, refreshes watched frame and runs, and returns `{ ok: true, rewoundTo, safetyCheckpoint, removedFiles, diff, checkpoints }`.

**Cross-Model Read-Only Judge.**
- `GET /herdr/judge?uid=<uid>` returns `{ ok: true, uid, latest, reviews }` (Auth only, read-only permitted; `400 missing_uid`).
- `POST /herdr/judge` requires Auth + `assertWritable`, 1 in-flight/uid (`409 judge_in_progress`), and 1 req / 5 s / uid (`429 rate_limited`). Accepts `{ uid, runId?, laneId?, judgePresetId?, includeVerify? (default true) }`. Auto-selects the first installed ACP preset whose `family !== authorFamily` (preference order: `claude-acp`, `agy-acp`, `codex-acp`, `opencode-acp`), falling back to any installed preset (`400 judge_engine_unavailable` if none). Errors include `400 empty_diff`, `404 agent_not_found`, and `408 judge_timeout` (90 s hard timeout followed by `sessionCancel`). Response:
  `{ ok: true, review: { id, uid, runId, laneId, authorFamily, judgePresetId, judgeLabel, verdict: 'approve'|'changes_requested'|'high_risk', summary, findings: [{ id, severity: 'critical'|'warning'|'nit', file, line, title, detail, suggestedFix }], findingCounts: { critical, warning, nit }, diffBytes, diffTruncated, parseError, durationMs, createdAt } }`.
  Non-JSON model output degrades safely (`parseError: true`, `verdict: 'changes_requested'`, `summary: raw.slice(0, 300)`, `findings: []`).

**Safe IDE Open (`POST /herdr/open-ide`).**
- Guards: Auth (403) + `assertWritable` (403), 2 req/s/uid (`429 rate_limited`).
- Request: `{ uid, ide }` where `ide` must be in `['cursor', 'code', 'zed']` (`400 invalid_ide`). Raw client `cwd` is ignored/rejected; the server resolves `cwd` solely from the local Herdr agent (`400 remote_ide_unsupported` / `missing_cwd`, `404 agent_not_found` / `cwd_not_found`), verifies a real directory, and executes `execFile(ide, [realCwd], { shell: false, timeout: 5_000 })` (`ENOENT` maps to `400 ide_not_installed`).

## Runtime semantics

**Adapter and pool.** `ctx.llm.registerAdapter` publishes `fleet-acp:<presetId>` routes. `ctx.agents.create` creates host-owned agents. Built-in presets are `agy-acp`, `claude-acp`, `codex-acp` and `opencode-acp`. A switch selects the live agent's model and saves its native selection. The client updates its binding optimistically and restores the previous binding on rejection. Busy, queued and subagent-owned sessions return 409. An inactive agent returns 404. The in-place switch feature flag can disable switching with 403. Old `fleet-acp-*` records are read-only and can be forked to a new host session.

`AcpProcessPool` reuses interactive clients keyed by `presetId::canonicalCwd` and isolates read-only Judge clients under `${presetId}::ro::${canonicalCwd}`. Read-only clients (`AcpClient({ readOnly: true })`) advertise `clientCapabilities.fs.writeTextFile = false`, reject `fs/write_text_file` with JSON-RPC error `-32000`, and unconditionally reject or cancel every `session/request_permission`. The pool coalesces concurrent acquisition per key, caches catalogs in `catalog-cache.json`, targets up to 4 processes with a 10-minute idle TTL, and skips active turns during eviction.

**Models and turns.** AGY supplies base model options and flattened model/effort IDs normalized to `baseModels[].efforts`. Mode is a separate selection. Defaults (200,000 context / 16,384 output tokens) apply when omitted. Auxiliary calls with `purpose` route to the saved native selection and never append to the active ACP thread. Tool activity renders as reasoning audit text. Provider retry policy sets `maxAttempts: 1`.

**Delta handoff.** Staged summaries progress `pending` → `unknown` (recorded immediately before send with request ID and digest) → `confirmed`. After an ambiguous failure, subsequent turns suppress duplicate delivery until the user confirms receipt or arms a resend.

**Push transport & transcript tailing.** The local hub uses one Unix socket subscription to Herdr v22 `events.subscribe` with 30 ms burst coalescing. Enabled remote hosts refresh state every 4 s and watched remote UIDs refresh every 2 s. `TranscriptTailer` decodes transcripts through `shared/transcript-decoder.js`, confines local `realpathSync` to `~/.claude`, `~/.codex`, `~/.gemini`, and `~/.pi`, initially reads up to 256 KiB, tails O(delta) bytes via `fs.watch`, and retains up to 60 turns. `/herdr/act` reserves a per-UID sliding 1 s rate slot before awaiting transport (14/s for `text`/`keys`, 2/s for `prompt`/`answer`; 429 on overflow; 409 `revision_conflict` with `currentRevision` and reservation rollback when `expectRevision` mismatches).

**Worktree isolation (`server/herdr/worktree-env.js`).**
- `.worktreeinclude` safe sync ignores blank/`#` lines, rejects `\0`, leading `/`, `\`, `~`, drive prefixes, `..`/`.` segments, and `.git`/`.git/**`, enforces `fs.realpathSync` containment under both `repoReal` and `wtReal` (blocking symlink escape with `reason: 'symlink_escape'`), enforces caps (`64` files, `10 MiB` per file, `32 MiB` total), and never overwrites existing tracked worktree files (`reason: 'exists'`).
- APFS CoW entries (`@cow:<relPath>`, max `4`) run `execFile('cp', ['-cR', srcReal, destAbs], { shell: false, timeout: 15_000 })` only on macOS (`darwin`) when enabled; non-macOS, non-APFS, or failed clones skip cleanly without falling back to a full copy.
- Deterministic lane env computes `port = String(base + laneIndex * 10)` (`laneIndex` `1..6`, default `base = 3100` → `3110..3160`), writes `FLEET_LANE_INDEX`, `FLEET_PORT_BASE`, `PORT`, `COMPOSE_PROJECT_NAME` to `<worktree>/.dsh-fleet.lane.env` (`0o600`), and idempotently appends `.dsh-fleet.lane.env` to the file returned by `git -C <worktree> rev-parse --git-path info/exclude`.
- Optional `.dsh-fleet.json` hooks accept strict `string[][]` arrays (`setupArgv`, `teardownArgv`, max `4` commands, max `32` args/command, zero `\0`, `shell: false`, `60 s` setup / `30 s` teardown timeout). Hooks execute only when `isolation.runHooks === true` AND `sha256(JSON.stringify({ setupArgv, teardownArgv }))` matches `config.trustedRepoHooks[repoReal]` (or is confirmed via `confirmed: true` + `isolation.trustHookHash`). Remote SSH machines skip local provisioning cleanly (`{ skipped: true, reason: 'remote_machine' }`).

**File-Lease Collision Radar.** `transport.js` caches up to 200 changed relative file paths alongside each `gitSummaryCache` entry without altering the public `diffSummary` object shape. `FleetRunManager` deduplicates lanes by `path.resolve(cwd)` so shared-cwd non-worktree runs emit zero false positives. Any file touched in `>= 2` distinct worktrees emits `{ file, laneIds, laneNames, uids, severity: 'high' | 'warning' }` (`high` when `>= 3` lanes or manifest/core entry files such as `package.json`, lockfiles, `server/index.js`, `client/sdk.js`, `client/store.js`, `client/styles.css`; capped at `50`). A 15 s background scan runs only while `listeners.size > 0 && getActiveRunCount() > 0` (`.unref?.()`, cleared on `dispose()`), pushing `herdr:runs` only when the summary/collision signature changes.

**Per-Turn Git Checkpoints (`server/herdr/checkpoints.js`).** Snapshots use a temporary `GIT_INDEX_FILE` in `os.tmpdir()` (`git read-tree HEAD` → `git add -A` → `git write-tree` → unlink temp index and `.lock`), leaving `git log`, `refs/*`, `git stash`, and `.git/index` untouched. Before indexing, a circuit-breaker checks `git status --porcelain=v1 -z --untracked-files=normal` and skips with `reason: 'repo_too_large_or_timeout'` if untracked files exceed `500`, untracked bytes exceed `50 MiB`, or the total deadline (`5,000 ms` manual / `2,000 ms` auto `pre-prompt`) expires (`SIGKILL`). Stored in `<dataDir>/checkpoints.json` (atomic write, fail-closed read, FIFO 20/uid, max 100 uids).

**Bilingual UI & Redacted Run Receipt Card (v0.7.1).**
- `client/i18n.js` provides a compact `en` / `zh` dictionary. Initial locale resolves `localStorage.getItem('dsh_fleet_locale')` → `document.documentElement.lang` / `navigator.language` (`'zh'` if prefix `zh`, else `'en'`). Switching in `⌘K → Settings` updates reactive store subscribers instantaneously without reload.
- `client/receipt-card.jsx` generates a deterministic `840×440` Obsidian Dark SVG summary card (`buildReceiptSvg(run, locale)`) with PNG download (offscreen `<canvas>`), Copy SVG, and Download SVG. **Strict redaction invariant**: the exported SVG/PNG must contain only aggregate metrics, sanitized run title, mode, lane labels, engine chips, diff totals, verify pass/fail ratio, collision badge, and winner badge—never filesystem paths (`/Users/...`, `/tmp/...`, `C:\...`), repo URLs, secrets, code snippets, or raw prompts.

## Distribution interface

### Health and doctor

Health reports the package version. Doctor returns HTTP 200 even when checks warn or fail. `checkedAt` is Unix time in milliseconds.

```json
{ "ok": true, "version": "0.7.1", "uptimeSec": 12, "dataDir": "...", "activeViewports": 0 }
```

```json
{
  "ok": true,
  "version": "0.7.1",
  "checkedAt": 1733580000000,
  "overall": "pass | warn | fail",
  "summary": { "pass": 8, "warn": 0, "fail": 0 },
  "checks": [
    {
      "id": "node | dsh-home | bundle | herdr-daemon | herdr-hooks | acp-engines | git-gh | license",
      "label": "Human readable check title",
      "status": "pass | warn | fail",
      "detail": "Concise observed value (e.g. client.js 165409 B, client/styles.css 22552 B)",
      "fix": "Optional 1-line actionable remediation command or null"
    }
  ]
}
```

Doctor performs 8 read-only checks with shell-free child processes (`bundle` enforces `client.js <= 256,000 B` and `client/styles.css <= 24,576 B`). CLI `--json` and `GET /plugin/fleet/doctor` share identical schemas.

### Offline commercial license

Wire token: `DSHF1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>`. Payload fields:

```text
{ "tier": "pro" | "team", "org": "Acme Labs", "email": "ops@acme.example", "seats": 5, "issuedAt": 1733580000000, "expiresAt": 1765116000000, "id": "lic_<id>" }
```

Verification uses the Ed25519 public key embedded in `server/license.js` (`DSH_FLEET_LICENSE_PUBKEY` overrides for tests or key rotation). Valid activations persist atomically at `<dataDir>/license.json` (`0o600`). `DSH_FLEET_LICENSE_KEY` overrides disk storage (`source: "env"`). Missing or expired licenses yield `tier: "community"`, `valid: false` with full core functionality enabled.

### CLI

Package metadata registers `"bin": { "dsh-fleet": "./bin/dsh-fleet.mjs" }`.

```text
dsh-fleet install [--dsh-home <dir>] [--profile web] [--dry-run] [--uninstall]
dsh-fleet doctor [--json] [--dsh-home <dir>]
dsh-fleet license status | activate <DSHF1...> | clear | verify <DSHF1...> [--dsh-home <dir>]
dsh-fleet --version | --help
```

Install targets `DSH_HOME` (default `~/.dsh`) and profile `web`, prints an exact plan on `--dry-run`, writes a timestamped `.bak-*` backup before modifying `profiles/<profile>/package.json`, and registers `"dsh-fleet": "link:<packageRoot>"`.

## Security threat model

| Asset or failure | Control and limit |
| --- | --- |
| DSH account, session and workspace data | Apply host `connection.requestRejection` (403) to every HTTP route including all 7 v0.7 routes. `server/herdr/*` has zero ACP imports and zero DSH session/workspace writers. |
| External machine or wrong target | Resolve SSH UID against enabled hosts and fail closed when disabled. Scope writes by `writePolicy`. Local-only features (`verify`, `checkpoints`, `open-ide`) explicitly reject remote UIDs. |
| `.worktreeinclude` & symlink escape | Reject absolute, `~`, drive-prefixed, `..`, and `.git` patterns; enforce `fs.realpathSync` containment in both source repo and target worktree; cap files/bytes; never overwrite tracked files. |
| Untrusted repo hooks & Arena verify | Never auto-execute `.dsh-fleet.json`. Require explicit SHA-256 hash trust confirmation (`confirmed: true` + `trustHookHash`) stored per canonical repo path. All hooks and `verifyArgv` require strict argv arrays and `shell: false`. |
| Read-Only Judge sandbox | Run Judge sessions in isolated `${preset}::ro::${cwd}` pool with `writeTextFile: false`, JSON-RPC `-32000` on write attempts, unconditional permission rejection, 64 KiB diff cap, and 90 s timeout + `sessionCancel`. |
| Rewind & IDE spoofing | Rewind requires `confirmed: true`, verifies 40-hex `treeOid` and canonical `cwd`, captures a mandatory `pre-rewind` safety backup first, and preserves `.git` and `.dsh-fleet.lane.env`. `open-ide` whitelists `cursor`/`code`/`zed` and resolves `cwd` exclusively from server-side `uid`. |
| Data leakage in Receipt Cards & licenses | Receipt SVG/PNG redacts all paths, URLs, prompts, secrets, and code snippets. License files save `0o600`, and APIs return masked keys only. |
| Cross-environment writes | Scope storage by `DSH_HOME` and verify served `dataDir`. Keep staging (`3082`, `~/.dsh-test`) strictly isolated from production (`3081`, `~/.dsh`). |

## Verification gate matrix

| Gate | Required evidence for v0.7.x release |
| --- | --- |
| Reproducible bundle | `bun run build:client` then `bun run check`. Classic host loader, allowed seeds, production JSX, byte-identical rebuild. `client.js` soft budget **≤ 192,000 B** (current ACP session-sync build: `192,000 B`, SHA-256 prefix `2283c557`), hard builder cap `256,000 B`. |
| CSS and client hygiene | `client/styles.css` **≤ 24,576 B** (current build: `24,542 B`, v0.7.0 `7e49249`: `22,552 B`). Zero `backdrop-filter`, zero native `<select>`, zero UI emoji (`\p{Extended_Pictographic}`), zero `dangerouslySetInnerHTML`, zero raw `fetch`/`EventSource` outside `client/sdk.js`. Validate Light and Obsidian Dark contrast. |
| Isolation and size | Core source in `bin/ + server/ + client/ + shared/` **≤ 9,800 LOC** (current worktree: `9,102 LOC`; v0.7.0 `7e49249`: `8,562 LOC`). Strict **zero** imports from `server/acp/*` across every `server/herdr/*.js`; `server/acp/transcript-decoder.js` remains deleted; `shared/transcript-decoder.js` exists; zero `shell: true`. |
| Runtime regression | `bun run test` passes 100% across ACP adapter, history/handoff, Herdr push, runs/PR, v0.7 isolation/judge/rewind, v0.7.1 i18n/receipt, CLI/doctor/license, and server hygiene suites (**118/118 passing in the current release check**). |
| Package & CI release | `bun run release:check` 5/5 PASS, including `npm pack --dry-run`. Includes `bin/dsh-fleet.mjs`, `index.js`, `client.js`, `client/styles.css`, `server/`, `shared/transcript-decoder.js`, `cordis.patch.yml`, `icon.svg`, `README.md`, `README.zh-CN.md`, `CHANGELOG.md`, `docs/`; excludes `site/`, `test/`, `scratch/`, `.github/`. Tag push `v*.*.*` triggers `.github/workflows/release.yml` generating tarball + `SHA256SUMS.txt`. |
| Staging & interactive showcase | Validate integrated package on `127.0.0.1:3082` (`~/.dsh-test`, prod `3081` untouched): Arena + Collision Radar + Batch Verify + Read-Only Judge + Split/Inline Diff + Checkpoint Rewind + Open in IDE + EN/ZH toggle + Redacted Receipt Card. Verify `site/` interactive playground across 1440/1024/768/390 and Light/Dark. |
