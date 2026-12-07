# dsh-fleet v0.6.0 specification

This specification defines the DSH plugin, its browser client and its offline distribution contract. The runtime baseline is Git revision `5e61ddd`. The v0.6 additions are the install/doctor/license CLI, diagnostics and license HTTP resources, the release package and a standalone showcase. Release acceptance applies to the integrated artifact. Historical measurements and module ownership are documented in [Architecture](ARCHITECTURE.md).

## Product scope and invariants

| Boundary | Required behavior |
| --- | --- |
| Native conversations | DSH owns the session, its active agent and model selection. A user can switch an eligible conversation, import history or fork with explicit context. Fleet does not change the user's global default when switching. |
| External agents | Herdr owns panes, workspaces and worktrees. Observing, prompting and orchestrating external agents must produce **zero writes to DSH session or workspace stores**. Only an explicit ACP import creates a DSH conversation from a viewport. |
| Local execution | Launch configured ACP binaries and Git, gh and SSH with argv and no local shell (`shell: false`, including the default for `execFile`). An intentional prompt to a shell pane executes in that pane. Run commands with the privileges of the host account. |
| Data ownership | Resolve `dataDir` to `<DSH_HOME>/fleet-v2`. The default home is `~/.dsh`. A profile manifest lives separately under `<DSH_HOME>/profiles/<profile>/`. Engine transcripts, Git objects and Herdr state belong to their respective tools. |
| Environment | Live release checks use `127.0.0.1:3082` and `~/.dsh-test`. Production `3081` and `~/.dsh` are outside that procedure. Selecting a port alone does not isolate storage. |
| Non-goals | Fleet supplies pane snapshots and explicit input. Full terminal attachment belongs to Herdr. Commercial seats are signed metadata. Central account provisioning, seat checkout and a hosted license service are outside v0.6. |

## HTTP conventions

All routes below use the prefix `/plugin/fleet`. The DSH connection guard runs before request dispatch, including health and SSE. On rejection it returns HTTP 403 with `{"ok":false,"reason":"forbidden"}`. The SDK uses same-origin credentials. JSON responses use UTF-8 and `Cache-Control: no-store`. The ordinary JSON request limit is 64 KiB. Malformed JSON returns 400 and oversized bodies take the 413 path. The upload endpoint has a larger envelope.

Tables list JSON keys. A trailing `?` denotes an optional request key. A successful JSON response includes `ok: true` unless indicated otherwise. Route parameters are URL-encoded. Unknown routes and missing receipts return 404. Handler errors can include `error`, `code` and `currentRevision`. Clients must also inspect operation and per-lane outcomes inside successful HTTP responses.

### Multiplexed SSE and watch leases

Open **one** `GET /plugin/fleet/stream?clientId=<id>` per client instance. Generate a stable, distinct ID for each tab and reuse it across reconnects. Omitting it makes the server generate an ID. The response uses `text/event-stream`, named events with one JSON `data` record, blank-line framing and a `: ping` comment every 20 s.

| Event | JSON data | Delivery |
| --- | --- | --- |
| `acp:snapshot` | `{presets, bindings}` | Initial snapshot and refreshed preset catalog. |
| `acp:binding` | The binding object itself, keyed by `sessionId` | Session change, broadcast to connected clients. |
| `herdr:state` | `{machines, workspaces, agents, discoveredMachines, updatedAt, localOnline, error, writePolicy}` | Initial state when available, then fleet updates. |
| `herdr:runs` | `{runs}` | Enriched run list on connection, run mutations and relevant state/frame changes. |
| `herdr:frame` | `{ok, uid, found, agent, screen, revision, screenRevision, truncated, turns, transcriptBound, approval, options, diffSummary, ts}` on success | Only clients watching that UID. A missing pane yields `ok: false`, `found: false` and an error. Fields such as `approval`, `diffSummary` and revisions can be null. |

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
| `GET /doctor` | — | HTTP 200 with the diagnostic report below |
| `GET /license` | — | HTTP 200 with normalized license view |
| `POST /license` | `{key}` or `{"action":"clear"}` | License view on success, HTTP 400 for an invalid activation |
| `GET /stream`, `POST /watch` | Client ID and optional viewport UID | SSE stream and watch response described above |

Config schema version 2 accepts `writePolicy` (`read-only`, default `dsh-only`, or `all`), `experimentalInPlaceSwitch` (default true), `customAcp[]` (`id,label,command,args,env?`) and `sshHosts[]` (`id,label,host,user?,port?,herdrBin?,enabled`). Machine discovery is separate from enabling an SSH host.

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
| `POST /acp/history/upload` | `filename, content, mode?, presetId?, workspaceId?, cwd?` | `binding, coverage`. JSON string content, up to 2 MiB UTF-8, within a 2 MiB + 64 KiB JSON envelope. |
| `POST /acp/fork` | `sourceSessionId, targetPresetId?, workspaceId?, cwd?, title?` | `binding, receipt` for the new child conversation |
| `POST /acp/import-herdr` | `uid, presetId?, workspaceId?, cwd?` | `binding` seeded from the observed turns or screen excerpt |
| `POST /acp/pool/flush` | — | `flushed, pool`. Releases idle processes and publishes a snapshot. |

Portable JSON uses `schema: "dsh-fleet-chat.v1"`, `schemaVersion: 1`, `exportedAt`, `source`, `title`, `cwdHint`, `coverage` and `turns`. Handoff carries `text, byteLength, digestHash, omittedTurns, missingAttachments, turnCount` with a 12 KiB summary budget. Preserve coverage information when moving between engines. Markdown, text and supported JSONL transcripts are also accepted.

### Herdr workbench, Git and run management

| Method and path | Input | Response or effect |
| --- | --- | --- |
| `GET /herdr/state` | Query `discover=1` to refresh machine discovery | `ok` plus the same fields as the state event |
| `POST /herdr/act` | `uid, kind, text?, keys?, expectRevision?` | `ok`; kinds are `prompt`, `answer`, `text`, `keys`. Key arrays contain 1–16 validated chords. |
| `GET /herdr/diff` | Query `uid, file?` | `cwd, branch, files, patch, truncated, stagedOnly, clean, pr` on success. Request a relative file for its patch. |
| `POST /herdr/git` | `uid, action` and action-specific fields below | `result, diff` after execution and cache invalidation |
| `GET /herdr/integrations` | — | `integrations` on the local Herdr host |
| `POST /herdr/integrations/install` | `id` | Installation result plus refreshed `integrations` |
| `POST /herdr/manage` | `action` and creation or pane fields | `operationId` and action result. A partially completed create may return HTTP 207, `ok: false`, `steps` and an existing pane ID. |
| `GET /herdr/runs` | — | `runs`, with lane state, cached approvals/diffs/PRs and counts |
| `POST /herdr/runs` | `title, repoCwd?, baseRef?, machineId?, createWorktrees?, lanes` | `run`. Check every lane's launch outcome. |
| `POST /herdr/runs/:id/action` | `action` and fields below | Updated `run, results[]` |
| `DELETE /herdr/runs/:id` | — | `ok`. Forgets run metadata. Panes and worktrees have a separate cleanup action. |

**Git.** `commit` requires `message` (1–4,096 UTF-8 bytes after trimming), stages **all** changes in the checkout, and returns `result.hash`. Review the whole worktree first. `revert-file` takes `file` within the repository. `push` sets upstream to `origin` for `HEAD`. `create-pr` pushes first and reuses an existing PR if found. `commit-push-pr` optionally commits dirty changes when a message is supplied, then runs that same push/PR sequence. PR fields are `title?, body?, base?, draft?`. All four actions other than plain commit require `confirmed: true`. A later failure can leave a successful commit or push in place.

**Manage.** For `rename`, `focus`, `close-pane` and `split-spawn`, pass a pane `uid`, with `name` for rename and `confirmed: true` for close. `create` (alias `create-agent`) accepts `machineId?, kind?, name?, cwd?, initialPrompt?, createWorktree?, branch?, baseRef?`. A new worktree needs a repository and branch. Supported kinds are `agy`, `claude`, `codex`, `pi`, `opencode`, `cursor`, `shell`. Shell creation returns the pane directly. Integration install IDs are `antigravity-cli`, `claude`, `codex`, `opencode`, `pi`, `cursor`.

**Runs.** Supply 1–6 lanes with `name?, kind?, branch?, prompt?`. Worktree creation defaults on and requires `repoCwd`. Defaults are `machineId: "local"` and `baseRef: "HEAD"`. `FleetRunManager` records `launched`, `partial` or `failed` per lane, retaining assigned pane/workspace IDs. `broadcast` sends `text` to present lanes (including shell panes). `interrupt` sends Ctrl+C to running lanes. `archive` and `unarchive` change metadata. `cleanup` requires `confirmed: true`, defaults to `closePanes: true, removeWorktrees: false`, and archives the run even if a lane fails. Inspect `results[]` before retrying.

If removal was requested, cleanup compares the checkout path with the main repo, checks worktree metadata (falls back to the run's creation flag when absent), and on local checkouts guards against a directory-valued `.git`. It issues `worktree.remove` with `force: true` **before** `close-pane`, once per workspace. Successful removal closes the associated pane. Otherwise the close step may still run. Save uncommitted lane work before opting into removal.

## Runtime semantics

**Adapter and pool.** `ctx.llm.registerAdapter` publishes `fleet-acp:<presetId>` routes. `ctx.agents.create` creates host-owned agents. Built-in presets are `agy-acp`, `claude-acp`, `codex-acp` and `opencode-acp`. A switch selects the live agent's model and saves its native selection. The client updates its binding optimistically and restores the previous binding on rejection. Busy, queued and subagent-owned sessions return 409. An inactive agent returns 404. The in-place switch feature flag can disable switching with 403. Old `fleet-acp-*` records are read-only and can be forked to a new host session.

`AcpProcessPool` reuses clients keyed by `presetId::canonicalCwd`, coalesces concurrent acquisition for the same key, and caches model/mode catalogs by preset in `catalog-cache.json`. The configured maximum is 4, idle TTL 10 minutes. On the baseline, eviction skips active turns; overlapping acquisitions on distinct keys or a full pool of active clients can exceed the configured count. A cached catalog can render while the executable is cold. Thread recovery uses the capabilities returned during initialization for `session/resume` and `session/load`; a new thread can be created on an unsupported or missing session.

**Models and turns.** AGY supplies base model options and flattened model/effort IDs. Normalize these to `baseModels[].efforts` using advertised combinations for each base; expose the selected base and its cropped `thought_level` separately. Apply model and effort through ACP configuration options when available. Mode is a separate selection. The adapter exposes context and token defaults (200,000 and 16,384 respectively) when the model omits them. Auxiliary calls with `purpose` (e.g. title/compaction) route to the saved native selection, with a local text fallback. They never append to the active ACP thread. Tool activity renders as reasoning audit text. Permission requests go through DSH approval and otherwise reject or cancel. Provider retry policy sets `maxAttempts: 1`.

**Delta handoff.** A staged summary is `pending`. Immediately before sending it, Fleet records `unknown` with a request ID and digest. A successful response advances the sync position and marks it `confirmed`. After an ambiguous failure, subsequent turns suppress that delta. Inspect the external thread, then explicitly confirm receipt or arm a resend. This avoids silent duplicate delivery while allowing the conversation to continue.

**Push transport.** The local hub uses one Unix socket subscription to Herdr v22 `events.subscribe`. Global variants use `{type}`: `workspace.created/updated/renamed/closed`, `worktree.created/removed` and `pane.created/closed/updated/exited/agent_detected` (each suffix denotes a separate event). The pane variants `pane.agent_status_changed` and `pane.scroll_changed` take `{type,pane_id}`. When pane IDs are initially unknown, the hub can try bare variants; on a strict daemon it falls back to global subscriptions and adds scoped events for watched panes. Bursts coalesce for 30 ms. Enabled remote hosts refresh state every 4 s while the hub is active, with a 2 s frame refresh for watched remote UIDs.

**Transcript and input.** A local `TranscriptTailer` binds by declared session identity or path, confines `realpathSync` to descendants of `~/.claude`, `~/.codex`, `~/.gemini` and `~/.pi`, and initially reads up to 256 KiB. `fs.watch` reads O(delta) appended bytes, buffers partial lines, checks inode/truncation and retains up to 60 turns. An unbound viewport shows the pane screen. Remote path tails use a confined SSH read. On `/herdr/act`, reserve a slot **before** awaiting transport. Each UID has a sliding one-second limit of 14 requests for text/keys and 2 for prompt/answer. Overflow returns 429. If `expectRevision` differs from the fresh snapshot, return 409 `revision_conflict` with `currentRevision` and roll back the reservation. Snapshot and send are separate RPCs. Re-read the frame before deciding whether to repeat input.

## Frozen v0.6 distribution interface

### Health and doctor

The health example is versioned. Doctor returns HTTP 200 even when the report contains failures. `checkedAt` is Unix time in milliseconds. The pipe-separated strings in the schema examples denote alternatives; each response selects a single value. Counts below illustrate the shape.

```json
{ "ok": true, "version": "0.6.0", "uptimeSec": 12, "dataDir": "...", "activeViewports": 0 }
```

```json
{
  "ok": true,
  "version": "0.6.0",
  "checkedAt": 1733580000000,
  "overall": "pass | warn | fail",
  "summary": { "pass": 6, "warn": 2, "fail": 0 },
  "checks": [
    {
      "id": "node | dsh-home | bundle | herdr-daemon | herdr-hooks | acp-engines | git-gh | license",
      "label": "Human readable check title",
      "status": "pass | warn | fail",
      "detail": "Concise observed value (e.g. Node v26.x / 4/4 engines installed)",
      "fix": "Optional 1-line actionable remediation command or null"
    }
  ]
}
```

Doctor performs read-only checks with shell-free child processes. The CLI's `--json` output and the HTTP report use the same fields. Inspect the status and remediation of each check.

### Offline commercial license

Wire token: `DSHF1.<base64url(JSON payload)>.<base64url(Ed25519 signature)>`. Payload fields and tier alternatives:

```text
{ "tier": "pro" | "team", "org": "Acme Labs", "email": "ops@acme.example", "seats": 5, "issuedAt": 1733580000000, "expiresAt": 1765116000000, "id": "lic_<id>" }
```

The signature covers the original UTF-8 JSON payload bytes decoded from the middle segment. Both binary segments use unpadded base64url. The seller generates keypairs and signs offline with `scripts/gen-license.mjs` and Node's built-in `node:crypto` Ed25519 implementation. Verification uses the public key embedded in `server/license.js`. `DSH_FLEET_LICENSE_PUBKEY` overrides the **verification public key** for tests or seller key rotation. The signing private key stays with the seller. Signature and expiry must pass before activation replaces the saved key. Persist atomically at `<dataDir>/license.json` with mode `0o600`.

`GET /plugin/fleet/license` returns HTTP 200 with this view:

```json
{
  "ok": true,
  "license": {
    "tier": "community | pro | team",
    "status": "community | active | expired | invalid",
    "valid": false,
    "org": null,
    "email": null,
    "seats": 1,
    "expiresAt": null,
    "id": null,
    "source": "none | file | env",
    "maskedKey": null
  }
}
```

`POST /plugin/fleet/license` accepts `{ "key": "DSHF1...." }`. Success returns HTTP 200 `{ "ok": true, "license": { ... } }`. An invalid token returns HTTP 400 `{ "ok": false, "code": "invalid_license", "error": "..." }`. Posting `{ "action": "clear" }` removes the saved license file and returns `{ "ok": true, "license": { "tier": "community", ... } }` for the file-only case. A configured `DSH_FLEET_LICENSE_KEY` takes precedence over the file and reports `source: "env"`. Clear affects file storage only. Clients use the masked view for display.

Missing or expired licenses yield `tier: "community"` and `valid: false`. Local conversations, runs and Git workflows remain available. Valid Pro/Team licenses enable commercial badge, organization attribution, seat metadata and priority support branding.

### CLI

Package metadata registers `"bin": { "dsh-fleet": "./bin/dsh-fleet.mjs" }`. Invoke directly or with `npx dsh-fleet`.

```text
dsh-fleet install [--dsh-home <dir>] [--profile web] [--dry-run] [--uninstall]
dsh-fleet doctor [--json] [--dsh-home <dir>]
dsh-fleet license status | activate <DSHF1...> | clear | verify <DSHF1...>
dsh-fleet --version | --help
```

Install targets the selected DSH home, defaulting to `DSH_HOME` or `~/.dsh`, and profile `web` by default. Dry-run prints the exact plan without writes. Before editing `profiles/<profile>/package.json`, save a timestamped `.bak-*` backup. Register `"dsh-fleet": "link:<repoRoot>"` or the installed package path. Uninstall reverses registration. Use the same DSH home for CLI license commands and the running host.

## Security threat model

| Asset or failure | Control and limit |
| --- | --- |
| DSH account, session and workspace data | Apply host rejection to every HTTP resource. Herdr runtime has no session-store writer. Config, ACP and commercial administration share the host's trust boundary. |
| External machine or wrong target | Resolve SSH UID against enabled hosts and fail closed when disabled. Scope writes by `writePolicy`. `dsh-only` checks the origin assigned by the HTTP handler. Caller identity comes from the DSH connection guard. Run archive/delete only change Fleet metadata. |
| Paths and executable inputs | Confine local transcript reads by real path and validate Git revert paths including symlinks. Use explicit argv for process launches and JSON stdin for remote operation data. ACP presets and SSH host configuration are trusted operator inputs. |
| Stale input, side effects and data loss | Use frame revision checks, action buckets and explicit confirmation for file revert, push, PR creation, close and cleanup. Diff summary caches for 2 s and PR status for 30 s. A missing PR result can mean gh is unavailable. Inspect current Git/Herdr state after a partial operation. |
| License tampering or exposure | Verify signature and expiry offline before saving, protect the file and public-key override, return masked metadata. Handle the token and backups as secrets. |
| Cross-environment writes | Scope storage by home and verify the served `dataDir`. A staging host still needs dedicated test worktrees and panes for actions on external tools. |

## Verification gate matrix

| Gate | Required evidence for a v0.6 release |
| --- | --- |
| Reproducible bundle | Run `bun run build:client` then `bun run check`. Classic host loader, allowed seeds, production JSX, byte-identical rebuild. `client.js` ≤ 140,000 B, hard builder cap 256,000 B. |
| CSS and client hygiene | CSS ≤ 18,432 B (target ≤ 18,000 B). Zero `backdrop-filter`, native `<select>` and UI emoji. Only `client/sdk.js` uses raw `fetch` or `EventSource`. Validate Light and Obsidian Dark contrast. |
| Isolation and size | Core source in `server/ + client/ + shared/ + bin/` ≤ 7,800 LOC. No imports from ACP or DSH session/workspace stores in `server/herdr/*`. At `5e61ddd`, `tailer.js` imports the pure decoder from `../acp/transcript-decoder.js`; the v0.5 hygiene test allows it. The broader v0.6 import gate remains open on that base. |
| Runtime regression | `bun run test` passes ACP adapter, history/handoff, Herdr push, runs/PR and host hygiene suites. Verify reconnect/watch cleanup, 409 reservation rollback, partial lane cleanup, restore to native and ambiguous delivery. |
| Commercial contract | Exercise dry-run/install/uninstall in an isolated profile, doctor with pass/warn/fail, valid/expired/tampered/clear license cases and file permissions. Confirm HTTP and CLI projections, healthy core workflows in Community. |
| Package | `bun run release:check` and `npm pack --dry-run`. Include `bin/dsh-fleet.mjs`, `index.js`, `client.js`, `server/`, `shared/`, `cordis.patch.yml`, `icon.svg`, `README.md`, `CHANGELOG.md`, `docs/`; exclude `site/`, `test/` and scratch files. |
| Staging and showcase | Validate the integrated package on 3082. Check real 3082 product screenshots under `site/assets/`, equal content edges, Light/Dark, no image captions, example-domain contacts and widths 1440/1024/768/390. Keep the site separate from the runtime bundle and tarball. |
