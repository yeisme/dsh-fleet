/**
 * Two-layer Zed-style ACP & local transcript history discovery + on-demand preview.
 *
 * Layer A: ACP native `session/list` for installed presets advertising `sessionCapabilities.list`.
 * Layer B: Bounded head/tail local scanner for Claude (`~/.claude/projects`), Codex (`~/.codex/sessions`),
 *          and AGY (`~/.gemini/antigravity-cli/brain`).
 *
 * Deduplicates by `${family}:${nativeSessionId}` with ACP native taking precedence while keeping
 * `filePath` so preview renders instantaneously without launching a subprocess.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AcpClient } from './client.js'

const HEAD_BYTES = 24 * 1024
const TAIL_BYTES = 24 * 1024
const MAX_SCAN_FILES = 250
const MAX_PREVIEW_BYTES = 1024 * 1024 // 1 MB bounded preview read
const MAX_PREVIEW_TURNS = 80

const gitRootCache = new Map()

export function normalizePath(p) {
  if (!p || typeof p !== 'string') return ''
  try {
    return fs.realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

export function resolveGitRoot(dirPath) {
  if (!dirPath) return ''
  const norm = normalizePath(dirPath)
  if (gitRootCache.has(norm)) return gitRootCache.get(norm)
  let root = norm
  try {
    if (fs.existsSync(norm)) {
      const out = execFileSync('git', ['-C', norm, 'rev-parse', '--show-toplevel'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500,
      }).trim()
      if (out) root = normalizePath(out)
    }
  } catch {}
  gitRootCache.set(norm, root)
  return root
}

export function sameWorkspace(cwdA, cwdB) {
  if (!cwdA || !cwdB) return false
  const a = normalizePath(cwdA)
  const b = normalizePath(cwdB)
  if (a === b) return true
  if (a.startsWith(b + path.sep) || b.startsWith(a + path.sep)) return true
  const rootA = resolveGitRoot(a)
  const rootB = resolveGitRoot(b)
  return Boolean(rootA && rootB && rootA === rootB)
}

function readBoundedLines(filePath) {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  try {
    if (stat.size <= HEAD_BYTES + TAIL_BYTES) {
      const buf = Buffer.alloc(stat.size)
      fs.readSync(fd, buf, 0, stat.size, 0)
      return { lines: buf.toString('utf8').split('\n').filter(Boolean), size: stat.size, mtimeMs: stat.mtimeMs }
    }
    const head = Buffer.alloc(HEAD_BYTES)
    const tail = Buffer.alloc(TAIL_BYTES)
    fs.readSync(fd, head, 0, HEAD_BYTES, 0)
    fs.readSync(fd, tail, 0, TAIL_BYTES, stat.size - TAIL_BYTES)
    const headLines = head.toString('utf8').split('\n')
    headLines.pop() // drop partial trailing line
    const tailLines = tail.toString('utf8').split('\n')
    tailLines.shift() // drop partial leading line
    return {
      lines: [...headLines.filter(Boolean), ...tailLines.filter(Boolean)],
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    }
  } finally {
    fs.closeSync(fd)
  }
}

function cleanTitle(raw, fallback = '未命名对话') {
  const s = String(raw || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!s) return fallback
  return s.length > 96 ? `${s.slice(0, 95)}…` : s
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block) continue
    if (typeof block === 'string') parts.push(block)
    else if (block.type === 'text' || block.type === 'input_text' || block.type === 'output_text') {
      if (typeof block.text === 'string') parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function walkFiles(dir, predicate, out = [], maxDepth = 4) {
  if (maxDepth < 0 || !fs.existsSync(dir)) return out
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.') && ent.name !== '.system_generated') continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      walkFiles(full, predicate, out, maxDepth - 1)
    } else if (ent.isFile() && predicate(full, ent.name)) {
      try {
        const st = fs.statSync(full)
        if (st.size > 0) out.push({ full, mtimeMs: st.mtimeMs, size: st.size })
      } catch {}
    }
  }
  return out
}

function scanClaudeLocal(homeDir) {
  const root = path.join(homeDir, '.claude/projects')
  const files = walkFiles(root, (_f, name) => name.endsWith('.jsonl') && !name.startsWith('agent-'), [], 3)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_SCAN_FILES)

  const items = []
  for (const f of files) {
    try {
      const { lines, mtimeMs } = readBoundedLines(f.full)
      let sessionId = path.basename(f.full, '.jsonl')
      let cwd = ''
      let title = ''
      let updatedAt = mtimeMs
      let messageCount = 0
      let isSidechain = false

      for (const line of lines) {
        let obj
        try { obj = JSON.parse(line) } catch { continue }
        if (obj.isSidechain) isSidechain = true
        if (obj.sessionId && typeof obj.sessionId === 'string') sessionId = obj.sessionId
        if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd
        if (obj.timestamp) {
          const ts = Date.parse(obj.timestamp)
          if (!Number.isNaN(ts)) updatedAt = Math.max(updatedAt, ts)
        }
        if (obj.type === 'summary' && typeof obj.summary === 'string' && !title) {
          title = cleanTitle(obj.summary, '')
        }
        if (obj.type === 'last-prompt' && typeof obj.lastPrompt === 'string' && !title) {
          title = cleanTitle(obj.lastPrompt, '')
        }
        if (obj.type === 'user' || obj.type === 'assistant') {
          messageCount += 1
          if (obj.type === 'user' && !title && !obj.isMeta) {
            const text = extractTextFromContent(obj.message?.content)
            if (text && text.includes('<command-args>')) {
              const m = text.match(/<command-args>([\s\S]*?)<\/command-args>/i)
              if (m?.[1]?.trim()) title = cleanTitle(m[1], '')
            } else if (
              text
              && !text.startsWith('<local-command')
              && !text.startsWith('<command-name')
              && !text.startsWith('<task-notification')
            ) {
              title = cleanTitle(text, '')
            }
          }
        }
      }
      if (isSidechain || messageCount === 0) continue
      items.push({
        key: `claude:${sessionId}`,
        family: 'claude',
        engineId: 'claude-acp',
        engineLabel: 'Claude Code',
        nativeSessionId: sessionId,
        title: title || `Claude ${sessionId.slice(0, 8)}`,
        cwd,
        updatedAt,
        messageCount,
        resumable: true,
        source: 'local',
        filePath: f.full,
      })
    } catch {}
  }
  return items
}

function scanCodexLocal(homeDir) {
  const root = path.join(homeDir, '.codex/sessions')
  const files = walkFiles(root, (_f, name) => name.endsWith('.jsonl'), [], 4)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, MAX_SCAN_FILES)

  const items = []
  for (const f of files) {
    try {
      const { lines, mtimeMs } = readBoundedLines(f.full)
      let sessionId = ''
      let cwd = ''
      let title = ''
      let updatedAt = mtimeMs
      let messageCount = 0
      let isSubagent = false

      for (const line of lines) {
        let obj
        try { obj = JSON.parse(line) } catch { continue }
        if (obj.timestamp) {
          const ts = Date.parse(obj.timestamp)
          if (!Number.isNaN(ts)) updatedAt = Math.max(updatedAt, ts)
        }
        if (obj.type === 'session_meta' && obj.payload) {
          if (obj.payload.id) sessionId = String(obj.payload.id)
          if (obj.payload.cwd) cwd = String(obj.payload.cwd)
          if (obj.payload.source && typeof obj.payload.source === 'object' && obj.payload.source.subagent) {
            isSubagent = true
          }
        }
        if (obj.type === 'response_item' && obj.payload?.type === 'message') {
          const role = obj.payload.role
          if (role === 'user' || role === 'assistant') {
            messageCount += 1
            if (role === 'user' && !title) {
              const text = extractTextFromContent(obj.payload.content)
              if (text && !text.startsWith('# AGENTS.md') && !text.startsWith('<environment_context')) {
                title = cleanTitle(text, '')
              }
            }
          }
        }
        if (obj.type === 'event_msg' && obj.payload?.type === 'user_message' && !title) {
          const text = String(obj.payload.message || '')
          if (text) title = cleanTitle(text, '')
          messageCount += 1
        }
      }
      if (isSubagent || !sessionId || messageCount === 0) continue
      items.push({
        key: `codex:${sessionId}`,
        family: 'codex',
        engineId: 'codex-acp',
        engineLabel: 'Codex',
        nativeSessionId: sessionId,
        title: title || `Codex ${sessionId.slice(0, 8)}`,
        cwd,
        updatedAt,
        messageCount,
        resumable: true,
        source: 'local',
        filePath: f.full,
      })
    } catch {}
  }
  return items
}

function scanAgyLocal(homeDir) {
  const brainDir = path.join(homeDir, '.gemini/antigravity-cli/brain')
  if (!fs.existsSync(brainDir)) return []
  let dirs
  try {
    dirs = fs.readdirSync(brainDir, { withFileTypes: true }).filter((d) => d.isDirectory())
  } catch {
    return []
  }

  const candidates = []
  for (const d of dirs) {
    const transcript = path.join(brainDir, d.name, '.system_generated/logs/transcript.jsonl')
    if (!fs.existsSync(transcript)) continue
    try {
      const st = fs.statSync(transcript)
      if (st.size > 0) candidates.push({ id: d.name, filePath: transcript, mtimeMs: st.mtimeMs })
    } catch {}
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const items = []
  for (const c of candidates.slice(0, MAX_SCAN_FILES)) {
    try {
      const { lines, mtimeMs } = readBoundedLines(c.filePath)
      let title = ''
      let cwd = ''
      let messageCount = 0
      for (const line of lines) {
        let obj
        try { obj = JSON.parse(line) } catch { continue }
        const type = obj.type || obj.kind || ''
        if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd
        if (!cwd && typeof obj.workspace === 'string') cwd = obj.workspace
        const role = obj.role || (type.includes('user') ? 'user' : type.includes('model') || type.includes('assistant') ? 'assistant' : '')
        if (role === 'user' || role === 'assistant') {
          messageCount += 1
          if (role === 'user' && !title) {
            const txt = typeof obj.text === 'string'
              ? obj.text
              : typeof obj.content === 'string'
                ? obj.content
                : extractTextFromContent(obj.content || obj.parts)
            if (txt) title = cleanTitle(txt, '')
          }
        }
      }
      if (messageCount === 0) continue
      items.push({
        key: `agy:${c.id}`,
        family: 'agy',
        engineId: 'agy-archive',
        engineLabel: 'AGY',
        nativeSessionId: c.id,
        title: title || `AGY ${c.id.slice(0, 8)}`,
        cwd,
        updatedAt: mtimeMs,
        messageCount,
        resumable: false, // AGY has no ACP native server; imports as readonly archive or L3 summary fork
        source: 'local',
        filePath: c.filePath,
      })
    } catch {}
  }
  return items
}

async function queryAcpNativeList(presets, cwd) {
  const results = []
  const eligible = (presets || []).filter((p) => p.installed && p.capabilities?.listSessions)
  await Promise.all(eligible.map(async (preset) => {
    const client = new AcpClient({
      command: preset.command,
      args: preset.args || [],
      cwd: cwd || process.cwd(),
      env: preset.env,
    })
    try {
      await client.initialize({ timeoutMs: 8000 })
      let cursor
      for (let page = 0; page < 3; page += 1) {
        const res = await client.sessionList({ cwd, cursor })
        const list = Array.isArray(res?.sessions) ? res.sessions : []
        for (const s of list) {
          if (!s?.sessionId) continue
          results.push({
            key: `${preset.family}:${s.sessionId}`,
            family: preset.family,
            engineId: preset.id,
            engineLabel: preset.label,
            nativeSessionId: String(s.sessionId),
            title: cleanTitle(s.title, `${preset.label} ${String(s.sessionId).slice(0, 8)}`),
            cwd: String(s.cwd || cwd || ''),
            updatedAt: s.updatedAt ? Date.parse(s.updatedAt) || Date.now() : Date.now(),
            messageCount: null,
            resumable: true,
            source: 'acp',
            filePath: null,
          })
        }
        if (!res?.nextCursor) break
        cursor = res.nextCursor
      }
    } catch {
      // Non-fatal: fall back cleanly to local transcript scan
    } finally {
      await client.close().catch(() => {})
    }
  }))
  return results
}

export async function listHistory({
  presets = [],
  workspaceCwd = '',
  engine = 'all',
  query = '',
  includeAcpList = false,
  homeDir = os.homedir(),
  limit = 100,
} = {}) {
  const localItems = [
    ...scanClaudeLocal(homeDir),
    ...scanCodexLocal(homeDir),
    ...scanAgyLocal(homeDir),
  ]
  const acpItems = includeAcpList ? await queryAcpNativeList(presets, workspaceCwd || undefined) : []

  // Merge & deduplicate by `${family}:${nativeSessionId}` (ACP wins metadata, preserves local filePath)
  const merged = new Map()
  for (const item of localItems) merged.set(item.key, item)
  for (const item of acpItems) {
    const prev = merged.get(item.key)
    merged.set(item.key, {
      ...prev,
      ...item,
      filePath: prev?.filePath || item.filePath || null,
      messageCount: item.messageCount ?? prev?.messageCount ?? null,
    })
  }

  const q = String(query || '').trim().toLowerCase()
  let items = [...merged.values()]
  if (engine && engine !== 'all') {
    items = items.filter((it) => it.family === engine || it.engineId === engine)
  }
  if (workspaceCwd) {
    items = items.filter((it) => sameWorkspace(it.cwd, workspaceCwd))
  }
  if (q) {
    items = items.filter((it) => (
      it.title.toLowerCase().includes(q)
      || it.cwd.toLowerCase().includes(q)
      || it.nativeSessionId.toLowerCase().includes(q)
      || it.engineLabel.toLowerCase().includes(q)
    ))
  }

  items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  return items.slice(0, limit)
}

function readTailUpTo(filePath, maxBytes = MAX_PREVIEW_BYTES) {
  const stat = fs.statSync(filePath)
  if (stat.size <= maxBytes) return fs.readFileSync(filePath, 'utf8')
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(maxBytes)
    fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes)
    const str = buf.toString('utf8')
    const nl = str.indexOf('\n')
    return nl >= 0 ? str.slice(nl + 1) : str
  } finally {
    fs.closeSync(fd)
  }
}

export function parseTranscriptTurns(item) {
  if (!item?.filePath || !fs.existsSync(item.filePath)) return []
  const raw = readTailUpTo(item.filePath, MAX_PREVIEW_BYTES)
  const lines = raw.split('\n').filter(Boolean)
  const turns = []

  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }

    if (item.family === 'claude') {
      if (obj.isMeta) continue
      if (obj.type === 'user') {
        const text = extractTextFromContent(obj.message?.content)
        if (text && !text.startsWith('<local-command') && !text.startsWith('<command-name')) {
          turns.push({ role: 'user', text, timestamp: Date.parse(obj.timestamp) || null })
        }
      } else if (obj.type === 'assistant') {
        const blocks = Array.isArray(obj.message?.content) ? obj.message.content : []
        const texts = []
        const thoughts = []
        const tools = []
        for (const b of blocks) {
          if (b?.type === 'text' && b.text) texts.push(b.text)
          else if (b?.type === 'thinking' && b.thinking) thoughts.push(b.thinking)
          else if (b?.type === 'tool_use') tools.push({ id: b.id, name: b.name, input: b.input })
        }
        const text = texts.join('\n').trim()
        const reasoning = thoughts.join('\n').trim()
        if (text || reasoning || tools.length) {
          turns.push({ role: 'assistant', text, reasoning, tools, timestamp: Date.parse(obj.timestamp) || null })
        }
      }
    } else if (item.family === 'codex') {
      if (obj.type === 'response_item' && obj.payload?.type === 'message') {
        const role = obj.payload.role
        const text = extractTextFromContent(obj.payload.content)
        if ((role === 'user' || role === 'assistant') && text) {
          if (role === 'user' && (text.startsWith('# AGENTS.md') || text.startsWith('<environment_context'))) continue
          turns.push({ role, text, timestamp: Date.parse(obj.timestamp) || null })
        }
      } else if (obj.type === 'event_msg' && obj.payload?.type === 'agent_message' && obj.payload.message) {
        turns.push({ role: 'assistant', text: String(obj.payload.message), timestamp: Date.parse(obj.timestamp) || null })
      }
    } else if (item.family === 'agy') {
      const type = obj.type || obj.kind || ''
      const role = obj.role || (type.includes('user') ? 'user' : type.includes('model') || type.includes('assistant') ? 'assistant' : '')
      if (role === 'user' || role === 'assistant') {
        const text = typeof obj.text === 'string'
          ? obj.text
          : typeof obj.content === 'string'
            ? obj.content
            : extractTextFromContent(obj.content || obj.parts)
        if (text) turns.push({ role, text, timestamp: obj.timestamp || null })
      }
    }
  }

  // Merge adjacent same-role turns produced by chunked JSONL writes
  const collapsed = []
  for (const t of turns) {
    const prev = collapsed[collapsed.length - 1]
    if (prev && prev.role === t.role) {
      if (t.text) prev.text = prev.text ? `${prev.text}\n${t.text}` : t.text
      if (t.reasoning) prev.reasoning = prev.reasoning ? `${prev.reasoning}\n${t.reasoning}` : t.reasoning
      if (t.tools?.length) prev.tools = [...(prev.tools || []), ...t.tools]
    } else {
      collapsed.push({ ...t })
    }
  }
  return collapsed.slice(-MAX_PREVIEW_TURNS)
}

export function buildSummaryContext(turns, meta = {}) {
  const recent = (turns || []).slice(-12)
  const lines = [
    `[Imported conversation context from ${meta.engineLabel || meta.family || 'external agent'}${meta.title ? ` — "${meta.title}"` : ''}]`,
    'Continue seamlessly from the prior conversation below:',
    '',
  ]
  for (const t of recent) {
    const who = t.role === 'user' ? 'User' : 'Assistant'
    const body = String(t.text || '').trim()
    if (!body) continue
    lines.push(`${who}: ${body.length > 900 ? `${body.slice(0, 900)}…` : body}`)
  }
  return lines.join('\n')
}
