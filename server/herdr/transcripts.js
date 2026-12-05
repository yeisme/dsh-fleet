/**
 * Transcript parser (Claude / Codex / AGY / Pi) + on-demand local Git diff reader (`shell: false`).
 * Pure read-only: NEVER writes to DSH session storage or external agent logs.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const MAX_TRANSCRIPT_BYTES = 256 * 1024
const MAX_TURNS = 60
const MAX_PATCH_BYTES = 120 * 1024

function extractText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const out = []
  for (const b of content) {
    if (!b) continue
    if (typeof b === 'string') out.push(b)
    else if (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') {
      if (typeof b.text === 'string') out.push(b.text)
    }
  }
  return out.join('\n').trim()
}

export function parseTranscriptLines(rawText, family = 'custom') {
  const lines = String(rawText || '').split('\n').filter(Boolean)
  const turns = []
  const f = String(family || '').toLowerCase()

  for (const line of lines) {
    let obj
    try { obj = JSON.parse(line) } catch { continue }

    if (f === 'claude') {
      if (obj.isMeta) continue
      if (obj.type === 'user') {
        const text = extractText(obj.message?.content)
        if (text && !text.startsWith('<local-command') && !text.startsWith('<command-name') && !text.startsWith('<task-notification')) {
          turns.push({ role: 'user', text, ts: Date.parse(obj.timestamp) || null })
        }
      } else if (obj.type === 'assistant') {
        const blocks = Array.isArray(obj.message?.content) ? obj.message.content : []
        const texts = []
        const thoughts = []
        const tools = []
        for (const b of blocks) {
          if (b?.type === 'text' && b.text) texts.push(b.text)
          else if (b?.type === 'thinking' && b.thinking) thoughts.push(b.thinking)
          else if (b?.type === 'tool_use') tools.push({ name: b.name, summary: b.input?.command || b.input?.file_path || b.input?.path || '' })
        }
        const text = texts.join('\n').trim()
        const reasoning = thoughts.join('\n').trim()
        if (text || reasoning || tools.length) {
          turns.push({ role: 'assistant', text, reasoning, tools, ts: Date.parse(obj.timestamp) || null })
        }
      }
    } else if (f === 'codex') {
      if (obj.type === 'response_item' && obj.payload?.type === 'message') {
        const role = obj.payload.role
        const text = extractText(obj.payload.content)
        if ((role === 'user' || role === 'assistant') && text) {
          if (role === 'user' && (text.startsWith('# AGENTS.md') || text.startsWith('<environment_context'))) continue
          turns.push({ role, text, ts: Date.parse(obj.timestamp) || null })
        }
      } else if (obj.type === 'event_msg' && obj.payload?.type === 'agent_message' && obj.payload.message) {
        turns.push({ role: 'assistant', text: String(obj.payload.message), ts: Date.parse(obj.timestamp) || null })
      } else if (obj.type === 'response_item' && obj.payload?.type === 'function_call') {
        turns.push({ role: 'assistant', text: '', tools: [{ name: obj.payload.name || 'tool', summary: '' }], ts: Date.parse(obj.timestamp) || null })
      }
    } else if (f === 'pi') {
      const msg = obj.message || obj
      const role = msg?.role
      if (role === 'user' || role === 'assistant') {
        const blocks = Array.isArray(msg.content) ? msg.content : []
        const texts = []
        const thoughts = []
        const tools = []
        if (typeof msg.content === 'string') texts.push(msg.content)
        for (const b of blocks) {
          if (b?.type === 'text' && b.text) texts.push(b.text)
          else if ((b?.type === 'thinking' || b?.type === 'reasoning') && (b.thinking || b.text)) thoughts.push(b.thinking || b.text)
          else if (b?.type === 'toolCall' || b?.type === 'tool_use') tools.push({ name: b.name || 'tool', summary: b.arguments?.command || b.arguments?.path || '' })
        }
        const text = texts.join('\n').trim()
        const reasoning = thoughts.join('\n').trim()
        if (text || reasoning || tools.length) {
          turns.push({ role, text, reasoning, tools, ts: Date.parse(obj.timestamp) || null })
        }
      }
    } else {
      // AGY or generic JSONL transcript
      const type = String(obj.type || obj.kind || '')
      const role = obj.role || (type.includes('user') ? 'user' : (type.includes('model') || type.includes('assistant')) ? 'assistant' : '')
      if (role === 'user' || role === 'assistant') {
        const text = typeof obj.text === 'string'
          ? obj.text
          : typeof obj.content === 'string'
            ? obj.content
            : extractText(obj.content || obj.parts)
        if (text) turns.push({ role, text, ts: obj.timestamp || null })
      }
    }
  }

  // Collapse adjacent same-role streaming chunks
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
  return collapsed.slice(-MAX_TURNS)
}

export function resolveLocalTranscriptPath(agent, homeDir = os.homedir()) {
  const sess = agent?.agentSession
  if (sess?.kind === 'path' && typeof sess.value === 'string' && fs.existsSync(sess.value)) {
    return sess.value
  }
  const sid = sess?.value || sess?.id
  if (sid && typeof sid === 'string') {
    if (agent.family === 'claude') {
      const base = path.join(homeDir, '.claude/projects')
      if (fs.existsSync(base)) {
        for (const d of fs.readdirSync(base)) {
          const candidate = path.join(base, d, `${sid}.jsonl`)
          if (fs.existsSync(candidate)) return candidate
        }
      }
    } else if (agent.family === 'agy') {
      const candidate = path.join(homeDir, '.gemini/antigravity-cli/brain', sid, '.system_generated/logs/transcript.jsonl')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return null
}

export function readLocalTranscriptTail(filePath, maxBytes = MAX_TRANSCRIPT_BYTES) {
  if (!filePath || !fs.existsSync(filePath)) return ''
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

export function parseGitDiffOutput({ status = '', numstat = '', patch = '' }) {
  const statMap = new Map()
  for (const line of String(numstat || '').split(/\r?\n/)) {
    const parts = line.split('\t')
    if (parts.length < 3) continue
    const added = parts[0] === '-' ? 0 : Number(parts[0]) || 0
    const removed = parts[1] === '-' ? 0 : Number(parts[1]) || 0
    const file = parts.slice(2).join('\t').trim()
    if (file) statMap.set(file, { added, removed })
  }

  const files = []
  for (const line of String(status || '').split(/\r?\n/)) {
    if (!line || line.length < 4) continue
    const code = line.slice(0, 2).trim() || 'M'
    let file = line.slice(3).trim()
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim()
    if (!file) continue
    const counts = statMap.get(file) || { added: 0, removed: 0 }
    files.push({
      path: file,
      status: code,
      added: counts.added,
      removed: counts.removed,
    })
  }
  return { files, patch: String(patch || '').slice(0, MAX_PATCH_BYTES) }
}

export async function readLocalGitDiff(cwd, filePath = '') {
  if (!cwd || !fs.existsSync(cwd)) return { files: [], patch: '', branch: '' }
  try {
    const [{ stdout: branch }, { stdout: status }, { stdout: numstat }] = await Promise.all([
      execFileAsync('git', ['-C', cwd, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 2500, encoding: 'utf8' }).catch(() => ({ stdout: '' })),
      execFileAsync('git', ['-C', cwd, 'status', '--porcelain=v1'], { timeout: 3500, encoding: 'utf8' }),
      execFileAsync('git', ['-C', cwd, 'diff', '--numstat'], { timeout: 3500, encoding: 'utf8' }).catch(() => ({ stdout: '' })),
    ])
    let patch = ''
    if (filePath) {
      const safeFile = String(filePath).replace(/^\.\/+/, '')
      const res = await execFileAsync('git', ['-C', cwd, 'diff', '--', safeFile], {
        timeout: 4000,
        maxBuffer: 2 * 1024 * 1024,
        encoding: 'utf8',
      }).catch(() => ({ stdout: '' }))
      patch = res.stdout || ''
      if (!patch) {
        const staged = await execFileAsync('git', ['-C', cwd, 'diff', '--cached', '--', safeFile], {
          timeout: 4000,
          maxBuffer: 2 * 1024 * 1024,
          encoding: 'utf8',
        }).catch(() => ({ stdout: '' }))
        patch = staged.stdout || ''
      }
    }
    return {
      branch: branch.trim(),
      ...parseGitDiffOutput({ status, numstat, patch }),
    }
  } catch {
    return { files: [], patch: '', branch: '' }
  }
}
