/**
 * Transcript parser (Claude / Codex / AGY / Pi) + on-demand local Git diff reader (`shell: false`).
 * Pure read-only: NEVER writes to DSH session storage or external agent logs.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { decodeTranscriptLines } from '../acp/transcript-decoder.js'

const execFileAsync = promisify(execFile)
const MAX_TRANSCRIPT_BYTES = 256 * 1024
const MAX_TURNS = 60
const MAX_PATCH_BYTES = 120 * 1024

export function parseTranscriptLines(rawText, family = 'custom') {
  return decodeTranscriptLines(rawText, family, { maxTurns: MAX_TURNS }).turns
}

function isUnderAllowedTranscriptRoot(filePath, homeDir = os.homedir()) {
  try {
    const rp = fs.realpathSync(filePath)
    const home = fs.realpathSync(homeDir)
    const roots = ['.claude', '.codex', '.gemini', '.pi'].map((d) => path.join(home, d))
    return roots.some((r) => rp.startsWith(r + path.sep))
  } catch {
    return false
  }
}

export function resolveLocalTranscriptPath(agent, homeDir = os.homedir()) {
  const sess = agent?.agentSession
  if (sess?.kind === 'path' && typeof sess.value === 'string' && fs.existsSync(sess.value)) {
    return isUnderAllowedTranscriptRoot(sess.value, homeDir) ? sess.value : null
  }
  const sid = sess?.value || sess?.id
  if (sid && typeof sid === 'string') {
    if (agent.family === 'claude') {
      const base = path.join(homeDir, '.claude/projects')
      if (fs.existsSync(base)) {
        for (const d of fs.readdirSync(base)) {
          const candidate = path.join(base, d, `${sid}.jsonl`)
          if (fs.existsSync(candidate) && isUnderAllowedTranscriptRoot(candidate, homeDir)) return candidate
        }
      }
    } else if (agent.family === 'agy') {
      const candidate = path.join(homeDir, '.gemini/antigravity-cli/brain', sid, '.system_generated/logs/transcript.jsonl')
      if (fs.existsSync(candidate) && isUnderAllowedTranscriptRoot(candidate, homeDir)) return candidate
    }
  }
  // NEVER guess transcript path from cwd+mtime (prevents cross-pane transcript leakage!)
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
