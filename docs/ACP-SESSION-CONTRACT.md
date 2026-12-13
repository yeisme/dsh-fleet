# ACP session contract (input, lock, sync)

This document freezes the **CONTRACT** phase of the ACP session model: one canonical host session identity, one idempotent message operation, one server-owned lock, and one monotonic sync cursor. It is the authority that `client/sdk.js`, `client/store.js`, the ACP adapter and the HTTP/SSE layer must agree on. It describes routes and payloads; it does **not** describe UI layout.

Status: live contract. The message, lock and reconcile surfaces are dispatched by `server/index.js` through the host-session gateway. The fields, states, codes and error payloads below remain the authority for the implementation.

Conflict vocabulary is mirrored in code as `SESSION_CONFLICT_CODES` (`client/sdk.js`) and the client operation states as `SESSION_OP_STATES` / `SESSION_OP_PENDING` (`client/store.js`).

## Surface ownership

Fleet never owns the user's transcript. Two surfaces read the same host session, and only one host owns rendering:

| Surface | Owner | May start a turn? | May render transcript? |
| --- | --- | --- | --- |
| DSH host Chat (native conversation composer and renderer) | DSH host | Yes, through the same server gate | Yes — the host renderer is the primary transcript |
| Fleet Chat (Fleet console workspace surface) | Fleet | Yes, through the same server gate | Yes, as a projection of `hostSessionId` turns/cursor |
| Fleet Inspector Live/Timeline | Fleet | No (read-only view) | Yes, read-only projection |
| Herdr pane prompt (`POST /herdr/act`, kind `prompt`) | Herdr | Yes, but **not** an ACP session turn | Reads pane viewport only |

Rules:

1. DSH host Chat remains host-owned. Fleet Chat is a **workspace surface**: it sends into and reads from the same host session, but it never replaces, re-parents or shadows the host conversation renderer. Fleet must keep working when the host conversation panel is closed.
2. Fleet Chat and the host composer must use the same server gate (`POST /acp/sessions/:hostSessionId/messages`). A surface must not call ACP `session/prompt` or the host agent `followup()` directly to bypass the lock.
3. Herdr pane input is a **Pane/Agent action**, not an ACP session message. It keeps its separate endpoint (`POST /herdr/act`), separate error code (`409 revision_conflict` with `currentRevision`) and separate UI label, and it never writes to the session cursor or the session lock.
4. Fleet Chat never constructs a second ACP thread. One `hostSessionId` has at most one active `acpThreadId` per `activeEngine`.

## Identity model

Four IDs exist and must not be conflated in payloads, events or UI copy.

| Field | Meaning | Mutability |
| --- | --- | --- |
| `hostSessionId` | DSH native host conversation ID. The only user-facing session entry point and the lock scope. | Stable for the conversation lifetime; survives engine switch, model change, handoff and thread reset. |
| `acpThreadId` | The external ACP thread ID belonging to the current `activeEngine`. On the wire it stays `acpSessionId` for compatibility. | Replaced by switch-engine, reset-thread and handoff migrate. |
| `herdrUid` | External Herdr pane/agent ID. Identifies a Herdr runtime body only. | Owned by Herdr; never equal to `acpThreadId`. |
| `operationId` | Caller-generated idempotency ID for exactly one user action. A retry reuses it. | Immutable once issued. |

Binding fields (existing, *live*): `sessionId`, `shared`, `origin`, `title`, `activeEngine`, `presetId`, `family`, `engineLabel`, `cwd`, `workspaceId`, `acpSessionId`, `savedNativeModel`, `engineThreads[presetId] = { acpSessionId, lastSyncedCount, generation, state, updatedAt }`, `catalogByEngine`, `currentModelId`, `currentBaseModel`, `currentThoughtLevel`, `readonly`, `legacy`, `status`, `error`, `pendingContext`, `handoff = { state, requestId, digestHash, updatedAt }`, `liveConnected`, `deltaStatus`, `createdAt`, `updatedAt`.

`engineThreads` is the per-engine history: switching engines does **not** delete the previous `acpThreadId`; it becomes inactive and is restored on switch-back. `sessionId` and `hostSessionId` are the same value; `acpSessionId` and `acpThreadId` are the same value. New payloads use the `hostSessionId` / `acpThreadId` spelling, and the aliases exist only for compatibility.

Reserved binding extensions (*contract*; the server may omit them until the BACKEND phase, and clients must tolerate `null`/absent values):

```text
sessionState: idle | sending | awaiting_permission | switching | handing_off | resetting | error | unknown
lock: { owner, operationId, kind, acquiredAt, expiresAt } | null
lastAcceptedInputId: string | null
lastCompletedOperationId: string | null
sync: { hostSeq, acpSeq, fleetSeq, state, digestHash }
```

`lock.owner` is always a redacted display label (see *Redaction*). `sync` mirrors the current `syncCursor`; when `sync` is absent the client keeps its own cursor.

## Message contract

`POST /plugin/fleet/acp/sessions/:hostSessionId/messages` (*contract*) accepts one user message for one host session.

Request:

```json
{
  "operationId": "op-3f2c1a9e",
  "clientId": "tab-a",
  "text": "summarize the failing test",
  "source": "host-composer",
  "expectedRevision": 42,
  "submit": true
}
```

| Key | Required | Notes |
| --- | --- | --- |
| `operationId` | yes | Caller-generated. Retries MUST reuse it. Two different operations MUST NOT share an ID. |
| `clientId` | no | SSE client ID of the caller. Used only to label the lock holder, never echoed raw in errors. |
| `text` | yes | Non-empty user message. Never persisted in operation receipts. |
| `source` | yes | `host-composer`, `fleet-chat` or `herdr-handoff`. Selects the display surface, not the permission level. |
| `expectedRevision` | no | Last observed `syncCursor.cursor`/host revision. A mismatch is `409 session_revision_conflict`. |
| `submit` | no | Defaults to `true`. `false` stages the message without starting a turn. |

Success response `200`:

```json
{
  "ok": true,
  "operationId": "op-3f2c1a9e",
  "sessionId": "host-session-1",
  "acceptedInputId": "in-7",
  "state": "accepted",
  "binding": { "sessionId": "host-session-1" },
  "syncCursor": { "cursor": 43, "hostSeq": 43, "acpSeq": 12, "fleetSeq": 43, "state": "synced", "digestHash": null }
}
```

`state` is one of `accepted` (turn started), `queued` (accepted into the host inbox behind an active turn) or `completed` (already finished, e.g. a replayed operation). `acceptedInputId` identifies the host-side inbox entry and is stable across replays of the same `operationId`.

Error responses:

| Code | HTTP | When | Payload |
| --- | --- | --- | --- |
| `session_busy` | 409 | Another operation holds the session lock. The message is **not** sent twice. | `lock`, `retryAfterMs`, `currentOperationId` |
| `operation_replay` | 409 | The `operationId` already completed. Returns the original outcome instead of resending. | `receipt`, `operationId`, `syncCursor` |
| `session_revision_conflict` | 409 | `expectedRevision` does not match the server cursor. | `syncCursor`, `binding`, `currentRevision` |
| `session_locked` | 423 | A valid lease is held by another client and cannot be pre-empted. | `lock` (redacted owner label + TTL), `retryAfterMs` |
| `not_host_session` | 400 | Target is a legacy `fleet-acp-*` record or not a host session. | `error` only |
| `host_session_unavailable` | 503 | The injected host agent/session boundary is missing or not ready. | `error` only |
| `forbidden` | 403 | Connection guard rejected the request. | `{ "ok": false, "reason": "forbidden" }` |

All failures use the shared envelope `{ "ok": false, "code"?: string, "error": string }`. Clients branch on `code` only; `error` is display text and is never parsed.

`409 session_revision_conflict` is the session-lock analogue of the pre-existing Herdr `409 revision_conflict`. They are different mechanisms with different codes: Herdr conflicts carry `currentRevision` for a pane viewport, session conflicts carry `syncCursor` for a host session.

## Lock contract

The server is the only lock authority. Clients may render lock state but must never infer idleness locally, because multiple tabs, reconnects, the host composer and background operations all share one session.

- **Lock scope** is `hostSessionId`, not an ACP process. `server/acp/pool.js` process reuse is not a session lock.
- **Exclusive write operations**: `prompt`, `switch-engine`, `set-model`, `set-mode`, `handoff`, `reset-thread`.
- **Read-only operations may run in parallel**: `export`, bindings query, history query, lock status. They must still report the current cursor.
- At most one active ACP prompt per `hostSessionId` at any time. Prompts may queue in the host inbox, but they never overlap inside one `acpThreadId`.
- `switch-engine`, `model`, `mode` and `reset-thread` must not overwrite an active prompt, a pending permission or an `unknown` handoff. They return `409 session_busy` or become an explicit queued operation.
- The lock record is `{ owner, operationId, kind, acquiredAt, expiresAt }`. `expiresAt` is a lease TTL used only for recovery from a dead client; it never pre-empts a live ACP turn. Active operations release in `finally`, and the server clears locks on process exit or connection close.
- Every write operation carries an `operationId`. The server persists the most recent receipts (process-local, bounded at 200) so a repeated request returns the same receipt and never re-prompts. Receipts contain IDs, states, counts and digests only — never prompt text, code, absolute paths or ACP tokens.
- Handoff's existing `pending -> unknown -> confirmed` state is preserved. `unknown` blocks automatic resend and requires an explicit reconcile before context is resent.
- `awaiting_permission` is an explicit lock-holding state: the lease is renewed while the ACP request is in flight, and either the permission answer or a cancel releases it deterministically.

Lock status surface: `GET /plugin/fleet/acp/sessions/:hostSessionId/lock` (*contract*) returns `{ ok, sessionId, lock, sessionState, retryAfterMs? }`; `POST .../lock` with `{ "action": "release", "operationId"? }` (*contract*) releases only the caller's own lease and returns the refreshed lock. A release for a lease held by another operation returns `423 session_locked`.

Session operation states (single vocabulary for server, store and UI):

| State | In `SESSION_OP_PENDING` | Meaning |
| --- | --- | --- |
| `idle` | no | No operation in flight |
| `accepted` | no | Server accepted the input and now holds the lock; turn starting. The client marks the operation pending once it enters `sending` or `queued`. |
| `sending` | yes | Prompt submitted to ACP/host, awaiting first evidence |
| `queued` | no (intent recorded) | Waiting behind an active turn |
| `awaiting_permission` | yes | ACP permission request is open |
| `switching` | yes | Engine switch in progress |
| `handing_off` | yes | Handoff check in progress |
| `resetting` | yes | Thread reset in progress |
| `completed` | no | Terminal success; receipt available |
| `error` | no | Terminal failure; retry reuses `operationId` |
| `unknown` | no | Association or sync state unknown; explicit reconcile required |
| `cancelled` | no | Caller abandoned the operation |

`SESSION_OP_PENDING` in `client/store.js` is exactly the client-side dedupe subset: `sending`, `queued`, `awaiting_permission`, `switching`, `handing_off`, `resetting`. A duplicate `operationId` in one of those states must never resend text. The server lock is broader than this set: it is held for any in-flight write operation, including a just-`accepted` one.

## Sync cursor and SSE

The DSH host session event stream is the primary sequence of user-visible transcript. ACP updates are the external engine event source. Fleet reads a single server/host projection of turns plus a cursor; it never assembles a second copy of the truth.

Cursor payload (`syncCursor`, also `binding.sync`):

| Field | Meaning |
| --- | --- |
| `cursor` | Monotonic per-session cursor. Derived as the max of the three sequence numbers when the server does not send one explicitly. |
| `hostSeq` | Last applied DSH host session event sequence |
| `acpSeq` | Last applied ACP update sequence |
| `fleetSeq` | Last applied Fleet projection sequence |
| `state` | `idle`, `syncing`, `synced`, `unknown` |
| `digestHash` | Optional bounded digest of the projection for cheap equality checks; never content |

Rules:

1. ACP updates must carry `hostSessionId`, `acpThreadId` and either the owning `operationId` or an association with the active operation. An update that cannot be associated moves the session to `sync.state = unknown` and must never trigger an automatic resend.
2. `acp:session-event` is the frozen session event name (SSE). Payload: `{ sessionId, operationId, acpThreadId, cursor, hostSeq, acpSeq, fleetSeq, eventKind, state, lock?, binding?, receipt?, content? }`. `content` is bounded to 2,400 characters and is projected only from ordinary user/model text; system messages, host-injected context, system reminders and time-context wrappers are omitted. An unassociated non-lifecycle event remains `state: unknown` and must not imply delivery. `eventKind` covers at minimum `accepted`, `delta`, `permission-request`, `turn-complete`, `error`, `lock`, `sync`.
3. `acp:binding` continues to deliver the full binding object and stays the source for binding fields. `acp:snapshot` remains `{ presets, bindings }`.
4. Events are applied only when they advance state: a stale `cursor` (`<= current`) or a duplicate `eventId` is dropped, not optimistically applied. Multiple lifecycle frames may legitimately share one `operationId`; the cursor distinguishes them.
5. Fleet Chat and the host composer show `queued`/`sending` after submit and only show "sent" once a server `accepted` or `completed` event arrives.
6. After a reconnect, clients reconcile with a cursor instead of resubmitting text: `POST /plugin/fleet/acp/sessions/:hostSessionId/reconcile` (*contract*) with `{ cursor, clientId }` returns `{ ok, sessionId, events[], binding, lock, syncCursor, state }`. Replayed events go through the same dedupe path as live SSE.
7. Operation status lookup remains available through `GET /plugin/fleet/operations/:id` (*live*), which returns the stored receipt or `404 not-found`.

`GET /plugin/fleet/stream?clientId=<id>` (*live*) stays the single SSE connection per client instance; the event names above are added to the existing set (`acp:snapshot`, `acp:binding`, `herdr:state`, `herdr:frame`, `herdr:runs`).

## Legacy `fleet-acp-*` compatibility

Legacy records stay first-class read-only history and never participate in the writable lock.

| Aspect | Behaviour |
| --- | --- |
| Discovery | Legacy records are loaded from `bindings.json` as `{ legacy: true, readonly: true, status: 'readonly' }` and appear in `GET /acp/bindings` with `shared: false`. |
| Host binding | A read-only host stub is registered when a persisted session exists; its prompt path throws a typed error telling the user to migrate. |
| Messaging | `POST .../messages`, `switch-engine`, `model`, `mode`, `reset-thread` and handoff mutate operations are rejected with `400 not_host_session`. No lock is acquired. |
| Migration | The only write path is explicit `POST /acp/fork` (handoff/fork), which creates a **new** host session with its own `hostSessionId` and its own lock scope. |
| Cursor | Legacy records have no `sync` cursor and are excluded from `acp:session-event` delivery. |
| Persistence | `fleet-acp-*` and `legacy` entries are never written back into `shared-sessions.json`. |

## Redaction and authorization

- The DSH connection guard runs before dispatch, including health, doctor, license, SSE, message, lock and reconcile routes. Rejection is `403 { "ok": false, "reason": "forbidden" }`.
- Lock and conflict payloads expose a redacted owner label only (`redactOwnerLabel`: paths become `[path]`, long opaque IDs become `[redacted]`, truncated to 48 chars). They never expose tokens, full client IDs, prompts, code or absolute paths.
- Operation receipts hold `operationId`, kind, state, counters, `digestHash` and target IDs. They never hold message text.
- `text` is accepted on the message endpoint only and is not echoed back in conflict payloads.
- Session-event `content` is a bounded transcript projection, never raw host event data; system/injected context is excluded before SSE or reconcile responses.
- Request bodies keep the 64 KiB JSON envelope; malformed JSON is `400`, oversized bodies take the `413` path.

## Route summary

| Method and path | Status | Purpose |
| --- | --- | --- |
| `POST /acp/sessions/:id/messages` | live | Idempotent host-session message send |
| `GET /acp/sessions/:id/lock` | live | Read lock/lease truth and `sessionState` |
| `POST /acp/sessions/:id/lock` | live | Release the caller's own lease |
| `POST /acp/sessions/:id/reconcile` | live | Cursor replay after reconnect |
| `GET /operations/:id` | live | Operation receipt lookup |
| `POST /acp/sessions/:id/switch-engine` | live | Exclusive engine switch (lock-held write) |
| `POST /acp/sessions/:id/model` | live | Exclusive model/effort change |
| `POST /acp/sessions/:id/mode` | live | Exclusive mode change |
| `POST /acp/sessions/:id/handoff` | live | Reconcile `pending`/`unknown` handoff |
| `POST /acp/sessions/:id/reset-thread` | live | Exclusive thread reset |
| `GET /acp/sessions/:id/export` | live | Read-only export, reports cursor |
| `POST /acp/sessions` | live | Create host session (no lock scope yet) |
| `GET /acp/bindings`, `GET /acp/presets`, `GET /stream` | live | Snapshot and SSE transport |
| `POST /herdr/act` | live | Herdr pane action — **not** an ACP session message |

## Acceptance for this phase

This phase wires the frozen message, lock, and reconcile vocabulary to the DSH host session boundary.

```bash
git diff --check
node --test test/acp-unified.test.mjs test/history-handoff.test.mjs test/v08-native-slots.test.mjs
node --test test/acp-session-lock.test.mjs test/acp-session-gateway.test.mjs test/client-session-sync.test.mjs
```

Expected: existing ACP round-trip, handoff and native-slot tests stay green alongside the gateway lock, replay, cursor, and client reconciliation tests.
