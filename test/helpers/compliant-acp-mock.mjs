/**
 * Compliant ACP JSON-RPC 2.0 mock stdio agent for V25 protocol tests.
 *
 * Implements:
 *  - `initialize` (configurable `loadSession`, `sessionCapabilities.list`, `sessionCapabilities.resume`)
 *  - `session/list` (with cursor / nextCursor pagination)
 *  - `session/resume` (resumes without emitting replay notifications)
 *  - `session/load` (per ACP spec: genuinely emits `session/update` replay notifications BEFORE
 *    responding to `session/load`)
 *  - `session/new`, `session/prompt`, `session/cancel`
 *
 * Can be spawned directly via `process.execPath` with `MOCK_ACP_CONFIG` JSON in `env`,
 * or configured via `createCompliantAcpMockSpec(options)`.
 */
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

export const COMPLIANT_ACP_MOCK_PATH = fileURLToPath(import.meta.url)

const DEFAULT_REPLAY_UPDATES = [
  {
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: 'Inspect the billing service.' },
  },
  {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Checking billing handlers and tests.' },
  },
  {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'Billing service passes all checks.' },
  },
]

export function createCompliantAcpMockSpec(options = {}) {
  return {
    command: process.execPath,
    args: [COMPLIANT_ACP_MOCK_PATH],
    env: {
      MOCK_ACP_CONFIG: JSON.stringify(options),
    },
  }
}

export function runCompliantAcpServer(config = {}, { input = process.stdin, output = process.stdout } = {}) {
  const loadSession = config.loadSession !== false
  const supportsList = config.supportsList !== false
  const supportsResume = config.supportsResume === true
  const agentInfo = config.agentInfo ?? {
    name: 'compliant-acp-mock',
    title: 'Compliant ACP Mock',
    version: '1.0.0',
  }
  const sessions = Array.isArray(config.sessions) && config.sessions.length > 0
    ? config.sessions
    : [
      {
        sessionId: 'remote-sess-1',
        cwd: '/tmp/project-alpha',
        title: 'Alpha Refactor',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        sessionId: 'remote-sess-2',
        cwd: '/tmp/project-beta',
        title: 'Beta Audit',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ]
  const pageSize = Number.isInteger(config.pageSize) && config.pageSize > 0 ? config.pageSize : sessions.length
  const replayBySession = config.replayBySession && typeof config.replayBySession === 'object'
    ? config.replayBySession
    : {}
  const defaultReplay = Array.isArray(config.replayUpdates) ? config.replayUpdates : DEFAULT_REPLAY_UPDATES
  const models = config.models ?? {
    currentModelId: 'mock-pro',
    availableModels: [{ modelId: 'mock-pro', name: 'Mock Pro' }],
  }
  const modes = config.modes ?? {
    currentModeId: 'code',
    availableModes: [{ id: 'code', name: 'Code' }],
  }

  let activeSessionId = config.defaultSessionId ?? 'new-sess-1'
  let newCounter = 0

  const send = (obj) => {
    output.write(JSON.stringify(obj) + '\n')
  }

  const sendUpdate = (sessionId, update) => {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update },
    })
  }

  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    } catch {
      return
    }

    if (msg.method === 'initialize') {
      const sessionCapabilities = {}
      if (supportsList) sessionCapabilities.list = {}
      if (supportsResume) sessionCapabilities.resume = {}
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession,
            sessionCapabilities,
          },
          agentInfo,
        },
      })
      return
    }

    if (msg.method === 'session/list') {
      if (!supportsList) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found: session/list' },
        })
        return
      }
      const offset = Number.parseInt(String(msg.params?.cursor ?? '0'), 10)
      const start = Number.isFinite(offset) && offset >= 0 ? offset : 0
      const slice = sessions.slice(start, start + pageSize)
      const nextCursor = start + pageSize < sessions.length ? String(start + pageSize) : null
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessions: slice,
          ...(nextCursor ? { nextCursor } : {}),
        },
      })
      return
    }

    if (msg.method === 'session/resume') {
      if (!supportsResume) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found: session/resume' },
        })
        return
      }
      const targetId = String(msg.params?.sessionId ?? '').trim() || activeSessionId
      activeSessionId = targetId
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: targetId,
          models,
          modes,
        },
      })
      return
    }

    if (msg.method === 'session/load') {
      if (!loadSession) {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32601, message: 'Method not found: session/load' },
        })
        return
      }
      const targetId = String(msg.params?.sessionId ?? '').trim() || activeSessionId
      activeSessionId = targetId
      const replayUpdates = Array.isArray(replayBySession[targetId]) ? replayBySession[targetId] : defaultReplay
      // Per ACP spec: emit all historical `session/update` notifications BEFORE responding to `session/load`.
      for (const update of replayUpdates) {
        sendUpdate(targetId, update)
      }
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: targetId,
          models,
          modes,
        },
      })
      return
    }

    if (msg.method === 'session/new') {
      newCounter += 1
      activeSessionId = newCounter === 1 && config.defaultSessionId
        ? config.defaultSessionId
        : `new-sess-${newCounter}`
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          sessionId: activeSessionId,
          models,
          modes,
        },
      })
      return
    }

    if (msg.method === 'session/prompt') {
      const targetId = String(msg.params?.sessionId ?? '').trim() || activeSessionId
      const promptText = String(msg.params?.prompt?.[0]?.text ?? '')
      sendUpdate(targetId, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `Echo: ${promptText}` },
      })
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { stopReason: 'end_turn' },
      })
      return
    }

    if (msg.method === 'session/cancel') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { ok: true },
      })
      return
    }

    if (msg.id !== undefined) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Unsupported method: ${String(msg.method ?? '')}` },
      })
    }
  })

  return rl
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(COMPLIANT_ACP_MOCK_PATH)
if (isMain) {
  let parsedConfig = {}
  if (typeof process.env.MOCK_ACP_CONFIG === 'string' && process.env.MOCK_ACP_CONFIG.trim() !== '') {
    try {
      parsedConfig = JSON.parse(process.env.MOCK_ACP_CONFIG)
    } catch {
      parsedConfig = {}
    }
  }
  runCompliantAcpServer(parsedConfig)
}
