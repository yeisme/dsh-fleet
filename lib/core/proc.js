import { spawn } from 'node:child_process'

export function shellSingleQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'"
}

export function runProcess(argv, options = {}) {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some((part) => typeof part !== 'string')) return Promise.resolve({ ok: false, code: null, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false, durationMs: 0 })
  const { cwd, timeoutMs = 15000, maxBytes = 1024 * 1024, env, stdin, signal } = options
  const started = Date.now()
  return new Promise((resolve) => {
    let child
    try { child = spawn(argv[0], argv.slice(1), { cwd, env: env ? { ...process.env, ...env } : undefined, shell: false, stdio: ['pipe', 'pipe', 'pipe'], signal }) } catch { resolve({ ok: false, code: null, signal: null, stdout: '', stderr: '', truncated: false, timedOut: false, durationMs: Date.now() - started }); return }
    const out = [], err = []
    let outBytes = 0, errBytes = 0, truncated = false, timedOut = false, settled = false, killTimer = null
    const limit = Number.isFinite(maxBytes) && maxBytes >= 0 ? maxBytes : 1024 * 1024
    const append = (chunks, bytes, chunk) => { const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)); if (bytes >= limit) return bytes; const remaining = limit - bytes; if (buffer.length > remaining) truncated = true; chunks.push(buffer.subarray(0, remaining)); return bytes + Math.min(buffer.length, remaining) }
    const finish = (code, closeSignal) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(killTimer); resolve({ ok: !timedOut && code === 0, code: Number.isInteger(code) ? code : null, signal: closeSignal ?? null, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), truncated, timedOut, durationMs: Date.now() - started }) }
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM') } catch {}; killTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 1000); killTimer.unref?.() }, Math.max(1, timeoutMs)); timer.unref?.()
    child.stdout?.on('data', (chunk) => { outBytes = append(out, outBytes, chunk) }); child.stderr?.on('data', (chunk) => { errBytes = append(err, errBytes, chunk) }); child.once('error', () => finish(null, null)); child.once('close', finish); child.stdin.end(stdin ?? '')
  })
}
